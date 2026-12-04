# Builds the CloudFormation template for the network and deployment resources.
"""Generate the persistent foundation; the disposable EB environment stays separate."""
import json
from pathlib import Path

ref = lambda name: {'Ref': name}
sub = lambda value: {'Fn::Sub': value}
att = lambda name, attr: {'Fn::GetAtt': [name, attr]}
resources = {}
outputs = {}

# Adds a named AWS resource to the CloudFormation template with its supplied properties.
def add(name, kind, **props):
    resources[name] = {'Type': 'AWS::' + kind, 'Properties': props}
    return ref(name)

# Returns the standard project and environment tags for AWS resources.
def tags(name):
    return [{'Key': 'Name', 'Value': name}, {'Key': 'Project', 'Value': 'INTEX'}]

vpc = add('Vpc', 'EC2::VPC', CidrBlock='172.22.0.0/20', EnableDnsSupport=True,
          EnableDnsHostnames=True, Tags=tags('intex-vpc'))
igw = add('InternetGateway', 'EC2::InternetGateway', Tags=tags('intex-igw'))
add('GatewayAttachment', 'EC2::VPCGatewayAttachment', VpcId=vpc, InternetGatewayId=igw)

# Each tier/AZ has an explicit route table. The main table remains local-only.
for tier, blocks in [('Edge', ['172.22.0.0/26', '172.22.0.64/26']),
                     ('App', ['172.22.2.0/24', '172.22.3.0/24']),
                     ('Data', ['172.22.8.0/25', '172.22.8.128/25'])]:
    for suffix, block, zone in zip(['A', 'B'], blocks, ['us-east-2a', 'us-east-2b']):
        name = tier + suffix
        subnet = add(name + 'Subnet', 'EC2::Subnet', VpcId=vpc, CidrBlock=block,
                     AvailabilityZone=zone, MapPublicIpOnLaunch=False,
                     Tags=tags('intex-' + tier.lower() + '-' + suffix.lower()))
        route_table = add(name + 'Routes', 'EC2::RouteTable', VpcId=vpc,
                          Tags=tags('intex-' + tier.lower() + '-' + suffix.lower() + '-rt'))
        add(name + 'Association', 'EC2::SubnetRouteTableAssociation',
            SubnetId=subnet, RouteTableId=route_table)
        if tier != 'Data':
            add(name + 'InternetRoute', 'EC2::Route', RouteTableId=route_table,
                DestinationCidrBlock='0.0.0.0/0', GatewayId=igw)
            resources[name + 'InternetRoute']['DependsOn'] = 'GatewayAttachment'
        outputs[name + 'Subnet'] = {'Value': subnet}

add('S3Endpoint', 'EC2::VPCEndpoint', VpcId=vpc, VpcEndpointType='Gateway',
    ServiceName=sub('com.amazonaws.${AWS::Region}.s3'),
    RouteTableIds=[ref('AppARoutes'), ref('AppBRoutes')])

alb = add('LoadBalancerSecurityGroup', 'EC2::SecurityGroup', VpcId=vpc,
          GroupDescription='INTEX public web entry; HTTP until custom domain and TLS are added',
          SecurityGroupIngress=[{'IpProtocol': 'tcp', 'FromPort': port, 'ToPort': port, 'CidrIp': '0.0.0.0/0'} for port in [80, 443]],
          SecurityGroupEgress=[{'IpProtocol': 'tcp', 'FromPort': 80, 'ToPort': 80, 'CidrIp': '172.22.2.0/23'}],
          Tags=tags('intex-alb-sg'))
app_sg = add('ApplicationSecurityGroup', 'EC2::SecurityGroup', VpcId=vpc,
             GroupDescription='INTEX app accepts HTTP only from the load balancer; no SSH',
             SecurityGroupIngress=[{'IpProtocol': 'tcp', 'FromPort': 80, 'ToPort': 80, 'SourceSecurityGroupId': alb}],
             Tags=tags('intex-app-sg'))
add('DatabaseSecurityGroup', 'EC2::SecurityGroup', VpcId=vpc,
    GroupDescription='Reserved INTEX database group; no database or inbound access provisioned',
    Tags=tags('intex-data-sg'))

# Builds the IAM trust policy that lets the selected AWS service assume a role.
def trust(service):
    return {'Version': '2012-10-17', 'Statement': [{'Effect': 'Allow',
            'Principal': {'Service': service}, 'Action': 'sts:AssumeRole'}]}

service = add('BeanstalkServiceRole', 'IAM::Role', RoleName='intex-beanstalk-service',
              AssumeRolePolicyDocument=trust('elasticbeanstalk.amazonaws.com'),
              ManagedPolicyArns=[sub('arn:${AWS::Partition}:iam::aws:policy/service-role/AWSElasticBeanstalkEnhancedHealth'),
                                 sub('arn:${AWS::Partition}:iam::aws:policy/AWSElasticBeanstalkManagedUpdatesCustomerRolePolicy')])
instance = add('InstanceRole', 'IAM::Role', RoleName='intex-beanstalk-instance',
               AssumeRolePolicyDocument=trust('ec2.amazonaws.com'),
               ManagedPolicyArns=[sub('arn:${AWS::Partition}:iam::aws:policy/AWSElasticBeanstalkWebTier'),
                                  sub('arn:${AWS::Partition}:iam::aws:policy/AmazonSSMManagedInstanceCore')])
profile = add('InstanceProfile', 'IAM::InstanceProfile', InstanceProfileName='intex-beanstalk-instance', Roles=[instance])
photo_bucket = add('FieldPhotoBucket', 'S3::Bucket',
                   BucketName=sub('intex-field-photos-${AWS::AccountId}-${AWS::Region}'),
                   PublicAccessBlockConfiguration={k: True for k in ['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets']},
                   BucketEncryption={'ServerSideEncryptionConfiguration': [{'ServerSideEncryptionByDefault': {'SSEAlgorithm': 'AES256'}}]},
                   Tags=tags('intex-field-photos'))
resources['FieldPhotoBucket']['DeletionPolicy'] = 'Retain'
resources['FieldPhotoBucket']['UpdateReplacePolicy'] = 'Retain'
add('FieldPhotoBucketPolicy', 'S3::BucketPolicy', Bucket=photo_bucket, PolicyDocument={
    'Version': '2012-10-17', 'Statement': [{'Effect': 'Deny', 'Principal': '*', 'Action': 's3:*',
    'Resource': [att('FieldPhotoBucket', 'Arn'), sub('${FieldPhotoBucket.Arn}/*')],
    'Condition': {'Bool': {'aws:SecureTransport': 'false'}}}]})
add('FieldPhotoAccess', 'IAM::Policy', PolicyName='intex-field-photo-access', Roles=[instance],
    PolicyDocument={'Version': '2012-10-17', 'Statement': [{'Effect': 'Allow',
        'Action': ['s3:GetObject', 's3:PutObject'],
        'Resource': sub('${FieldPhotoBucket.Arn}/uploads/field/*')}]})
bucket = add('ArtifactBucket', 'S3::Bucket', BucketName=sub('elasticbeanstalk-intex-${AWS::AccountId}-${AWS::Region}'),
             PublicAccessBlockConfiguration={k: True for k in ['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets']},
             BucketEncryption={'ServerSideEncryptionConfiguration': [{'ServerSideEncryptionByDefault': {'SSEAlgorithm': 'AES256'}}]},
             Tags=tags('intex-deployment-artifacts'))
resources['ArtifactBucket']['DeletionPolicy'] = 'Retain'
resources['ArtifactBucket']['UpdateReplacePolicy'] = 'Retain'
add('ArtifactBucketPolicy', 'S3::BucketPolicy', Bucket=bucket, PolicyDocument={
    'Version': '2012-10-17', 'Statement': [{'Effect': 'Deny', 'Principal': '*', 'Action': 's3:*',
    'Resource': [att('ArtifactBucket', 'Arn'), sub('${ArtifactBucket.Arn}/*')],
    'Condition': {'Bool': {'aws:SecureTransport': 'false'}}}]})

provider = add('GitHubOidcProvider', 'IAM::OIDCProvider', Url='https://token.actions.githubusercontent.com',
               ClientIdList=['sts.amazonaws.com'])
deploy = add('GitHubDeployRole', 'IAM::Role', RoleName='intex-github-deploy',
    AssumeRolePolicyDocument={'Version': '2012-10-17', 'Statement': [{
        'Effect': 'Allow', 'Principal': {'Federated': provider}, 'Action': 'sts:AssumeRoleWithWebIdentity',
        'Condition': {'StringEquals': {'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                                     'token.actions.githubusercontent.com:sub': 'repo:landon-pack@144623398/INTEX@1470457180:ref:refs/heads/main'}}}]},
    Policies=[{'PolicyName': 'DeployOnlyINTEX', 'PolicyDocument': {'Version': '2012-10-17', 'Statement': [
        {'Effect': 'Allow', 'Action': ['s3:PutObject', 's3:GetObject', 's3:GetObjectAcl'], 'Resource': sub('${ArtifactBucket.Arn}/releases/*')},
        {'Effect': 'Allow', 'Action': ['s3:ListBucket', 's3:GetBucketLocation'], 'Resource': att('ArtifactBucket', 'Arn')},
        {'Effect': 'Allow', 'Action': ['s3:GetObjectAcl'],
         'Resource': [att('ArtifactBucket', 'Arn'), sub('${ArtifactBucket.Arn}/*'),
                      sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}'),
                      sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/*')]},
        {'Effect': 'Allow', 'Action': ['s3:PutObjectAcl', 's3:DeleteObject'],
         'Resource': sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/environments/e-px9qjcrhrq/_runtime/_versions/INTEX/*')},
        {'Sid': 'CleanupINTEXGeneratedRuntime', 'Effect': 'Allow', 'Action': ['s3:DeleteObject'],
         'Resource': [sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/environments/e-px9qjcrhrq/_runtime/*'), sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/_runtime/_embedded_extensions/INTEX/*')]},
        {'Sid': 'ReadINTEXCompiledTemplates', 'Effect': 'Allow', 'Action': ['s3:GetObject'],
         'Resource': sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}/environments/e-px9qjcrhrq/*')},
        {'Effect': 'Allow', 'Action': ['s3:CreateBucket', 's3:GetBucketLocation', 's3:GetBucketPolicy'],
         'Resource': sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}')},
        {'Effect': 'Allow', 'Action': ['s3:GetObject', 's3:PutObject'],
         'Resource': [sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/environments/e-px9qjcrhrq/*'), sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/_runtime/_embedded_extensions/INTEX/*')]},
        {'Effect': 'Allow', 'Action': ['s3:GetObjectAcl'],
         'Resource': [sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/environments/e-px9qjcrhrq/*'), sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/_runtime/_embedded_extensions/INTEX/*')]},
        {'Effect': 'Allow', 'Action': ['s3:ListBucket'],
         'Resource': sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}'),
        },
        {'Effect': 'Allow', 'Action': ['s3:PutObjectAcl'],
         'Resource': [sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/environments/e-px9qjcrhrq/*'), sub('arn:${AWS::Partition}:s3:::elasticbeanstalk-${AWS::Region}-${AWS::AccountId}/resources/_runtime/_embedded_extensions/INTEX/*')],
         'Condition': {'StringEquals': {'s3:x-amz-acl': ['private', 'bucket-owner-full-control']}}},
        {'Effect': 'Allow', 'Action': ['elasticbeanstalk:CreateApplicationVersion'],
         'Resource': [sub('arn:${AWS::Partition}:elasticbeanstalk:${AWS::Region}:${AWS::AccountId}:application/INTEX'),
                      sub('arn:${AWS::Partition}:elasticbeanstalk:${AWS::Region}:${AWS::AccountId}:applicationversion/INTEX/*')]},
        {'Effect': 'Allow', 'Action': ['elasticbeanstalk:UpdateEnvironment'],
         'Resource': sub('arn:${AWS::Partition}:elasticbeanstalk:${AWS::Region}:${AWS::AccountId}:environment/INTEX/intex-web')},
        # Use the same action families as AWS's Beanstalk administrator policy,
        # with deployment-control resources limited to this INTEX environment.
        {'Effect': 'Allow', 'Action': ['ec2:Describe*', 'autoscaling:Describe*', 'elasticloadbalancing:Describe*'], 'Resource': '*'},
        {'Effect': 'Allow', 'Action': ['autoscaling:*'],
         'Resource': sub('arn:${AWS::Partition}:autoscaling:${AWS::Region}:${AWS::AccountId}:autoScalingGroup:*:autoScalingGroupName/awseb-e-px9qjcrhrq-stack-*')},
        {'Effect': 'Allow', 'Action': ['cloudformation:*'],
         'Resource': sub('arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:stack/awseb-e-px9qjcrhrq-stack/*')},
        {'Effect': 'Allow', 'Action': ['logs:CreateLogGroup', 'logs:PutRetentionPolicy', 'logs:TagResource', 'logs:UntagResource', 'logs:ListTagsForResource'],
         'Resource': sub('arn:${AWS::Partition}:logs:${AWS::Region}:${AWS::AccountId}:log-group:/aws/elasticbeanstalk/intex-web/*')},
        {'Effect': 'Allow', 'Action': ['logs:DescribeLogGroups'], 'Resource': '*'},
        {'Effect': 'Allow', 'Action': ['elasticloadbalancing:ModifyListener'],
         'Resource': sub('arn:${AWS::Partition}:elasticloadbalancing:${AWS::Region}:${AWS::AccountId}:listener/app/awseb--AWSEB-Hsidkzn6X0Qr/c7cb14935e8ecba0/*')},
        {'Effect': 'Allow', 'Action': ['iam:PassRole'],
         'Resource': [att('BeanstalkServiceRole', 'Arn'), att('InstanceRole', 'Arn')],
         'Condition': {'StringEquals': {'iam:PassedToService': ['elasticbeanstalk.amazonaws.com', 'ec2.amazonaws.com', 'cloudformation.amazonaws.com']}}},
        {'Effect': 'Allow', 'Action': ['elasticbeanstalk:DescribeEnvironments', 'elasticbeanstalk:DescribeEvents',
                                     'elasticbeanstalk:DescribeApplicationVersions', 'elasticbeanstalk:DescribeEnvironmentHealth'], 'Resource': '*'}
    ]}}])

add('Application', 'ElasticBeanstalk::Application', ApplicationName='INTEX',
    Description='INTEX Node.js and Express; persistent application, independently disposable environment')
for name, value in {'VpcId': vpc, 'LoadBalancerSecurityGroup': alb, 'ApplicationSecurityGroup': app_sg,
                    'ServiceRoleArn': att('BeanstalkServiceRole', 'Arn'), 'InstanceProfile': profile,
                    'ArtifactBucket': bucket, 'FieldPhotoBucket': photo_bucket,
                    'GitHubDeployRoleArn': att('GitHubDeployRole', 'Arn')}.items():
    outputs[name] = {'Value': value}
template = {'AWSTemplateFormatVersion': '2010-09-09',
            'Description': 'INTEX independent six-subnet foundation in Ohio. No NAT or database.',
            'Resources': resources, 'Outputs': outputs}
Path(__file__).with_name('foundation.json').write_text(json.dumps(template, indent=2) + '\n')
print(f'Generated foundation.json: {len(resources)} resources')
