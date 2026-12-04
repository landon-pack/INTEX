# Creates the AWS environment that runs the website, using the project's existing network and AWS roles.
"""Run in Ohio CloudShell after the foundation succeeds and intex.zip is uploaded.

This explicitly creates paid infrastructure. CI intentionally cannot run it.
"""
import json
from pathlib import Path
import boto3

REGION = 'us-east-2'
eb = boto3.client('elasticbeanstalk', region_name=REGION)
cfn = boto3.client('cloudformation', region_name=REGION)
s3 = boto3.client('s3', region_name=REGION)
identity = boto3.client('sts').get_caller_identity()
if identity['Account'] != '246504784148':
    raise SystemExit('Wrong AWS account; refusing to create resources')
existing = eb.describe_environments(ApplicationName='INTEX', EnvironmentNames=['intex-web'])['Environments']
if existing:
    raise SystemExit('intex-web already exists; inspect it rather than recreating it')
stack = cfn.describe_stacks(StackName='intex-foundation')['Stacks'][0]
if stack['StackStatus'] not in ('CREATE_COMPLETE', 'UPDATE_COMPLETE'):
    raise SystemExit('Foundation is not ready')
out = {item['OutputKey']: item['OutputValue'] for item in stack['Outputs']}
bundle = Path('dist/intex.zip')
if not bundle.exists():
    raise SystemExit('Run npm ci and npm run bundle first')
version = 'bootstrap-' + __import__('hashlib').sha256(bundle.read_bytes()).hexdigest()[:12]
key = 'releases/' + version + '.zip'
s3.upload_file(str(bundle), out['ArtifactBucket'], key)
if not eb.describe_application_versions(ApplicationName='INTEX', VersionLabels=[version])['ApplicationVersions']:
    eb.create_application_version(ApplicationName='INTEX', VersionLabel=version,
        SourceBundle={'S3Bucket': out['ArtifactBucket'], 'S3Key': key})
options = []
# Adds one named configuration parameter to the generated environment template.
def option(namespace, name, value):
    options.append({'Namespace': namespace, 'OptionName': name, 'Value': str(value)})
option('aws:elasticbeanstalk:environment', 'EnvironmentType', 'LoadBalanced')
option('aws:elasticbeanstalk:environment', 'LoadBalancerType', 'application')
option('aws:elasticbeanstalk:environment', 'ServiceRole', out['ServiceRoleArn'])
option('aws:autoscaling:launchconfiguration', 'IamInstanceProfile', out['InstanceProfile'])
option('aws:autoscaling:launchconfiguration', 'SecurityGroups', out['ApplicationSecurityGroup'])
option('aws:autoscaling:launchconfiguration', 'DisableIMDSv1', 'true')
option('aws:autoscaling:launchconfiguration', 'RootVolumeType', 'gp3')
option('aws:autoscaling:launchconfiguration', 'RootVolumeSize', '10')
option('aws:ec2:instances', 'InstanceTypes', 't3.micro')
option('aws:autoscaling:asg', 'MinSize', '1')
option('aws:autoscaling:asg', 'MaxSize', '1')
option('aws:ec2:vpc', 'VPCId', out['VpcId'])
option('aws:ec2:vpc', 'Subnets', ','.join(out[x] for x in ['AppASubnet', 'AppBSubnet']))
option('aws:ec2:vpc', 'ELBSubnets', ','.join(out[x] for x in ['EdgeASubnet', 'EdgeBSubnet']))
option('aws:ec2:vpc', 'ELBScheme', 'public')
option('aws:ec2:vpc', 'AssociatePublicIpAddress', 'true')
option('aws:elbv2:loadbalancer', 'SecurityGroups', out['LoadBalancerSecurityGroup'])
option('aws:elbv2:loadbalancer', 'ManagedSecurityGroup', out['LoadBalancerSecurityGroup'])
option('aws:elasticbeanstalk:environment:process:default', 'HealthCheckPath', '/health/live')
option('aws:elasticbeanstalk:environment:process:default', 'MatcherHTTPCode', '200')
option('aws:elasticbeanstalk:environment:process:default', 'DeregistrationDelay', '20')
option('aws:elasticbeanstalk:application:environment', 'NODE_ENV', 'production')
option('aws:elasticbeanstalk:healthreporting:system', 'SystemType', 'enhanced')
option('aws:elasticbeanstalk:cloudwatch:logs', 'StreamLogs', 'true')
option('aws:elasticbeanstalk:cloudwatch:logs', 'RetentionInDays', '7')
option('aws:elasticbeanstalk:cloudwatch:logs', 'DeleteOnTerminate', 'true')
option('aws:elasticbeanstalk:command', 'DeploymentPolicy', 'AllAtOnce')
option('aws:elasticbeanstalk:managedactions', 'ManagedActionsEnabled', 'false')
Path('infra/environment-options.json').write_text(json.dumps(options, indent=2) + '\n')
response = eb.create_environment(ApplicationName='INTEX', EnvironmentName='intex-web',
    SolutionStackName='64bit Amazon Linux 2023 v6.12.4 running Node.js 24',
    VersionLabel=version, OptionSettings=options, Tags=[{'Key': 'Project', 'Value': 'INTEX'}])
print(json.dumps({key: response.get(key) for key in ['EnvironmentName', 'EnvironmentId', 'Status', 'CNAME']}, indent=2))
