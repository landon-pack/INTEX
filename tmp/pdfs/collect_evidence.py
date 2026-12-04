# Collects AWS configuration evidence for the deployment handoff.
import subprocess,json,pathlib
out=pathlib.Path('output/pdf/evidence')
def aws(*args):
 return subprocess.check_output(['aws','--profile','intex','--region','us-east-2','--no-cli-pager',*args],text=True)
def save(name,*args):
 v=aws(*args);(out/name).write_text(v);return json.loads(v) if name.endswith('.json') else v
save('subnets.txt','ec2','describe-subnets','--filters','Name=vpc-id,Values=vpc-0e54772f53d5d7724','--query',"Subnets[*].{Name:Tags[?Key=='Name']|[0].Value,SubnetId:SubnetId,AZ:AvailabilityZone,CIDR:CidrBlock,State:State}",'--output','table')
save('vpc.json','ec2','describe-vpcs','--vpc-ids','vpc-0e54772f53d5d7724','--query','Vpcs[0].{VpcId:VpcId,IsDefault:IsDefault,PrimaryIPv4:CidrBlock,AssociatedIPv4CIDRs:CidrBlockAssociationSet[?CidrBlockState.State==`associated`].CidrBlock}','--output','json')
save('environment.json','elasticbeanstalk','describe-environments','--environment-names','intex-web','--output','json')
save('rds.json','rds','describe-db-instances','--db-instance-identifier','intex-postgres','--output','json')
save('autoscaling.json','autoscaling','describe-auto-scaling-groups','--auto-scaling-group-names','awseb-e-px9qjcrhrq-stack-AWSEBAutoScalingGroup-cDp1F28xaSYh','--output','json')
save('loadbalancer.json','elbv2','describe-load-balancers','--load-balancer-arns','arn:aws:elasticloadbalancing:us-east-2:246504784148:loadbalancer/app/awseb--AWSEB-Hsidkzn6X0Qr/c7cb14935e8ecba0','--output','json')
save('listeners.json','elbv2','describe-listeners','--load-balancer-arn','arn:aws:elasticloadbalancing:us-east-2:246504784148:loadbalancer/app/awseb--AWSEB-Hsidkzn6X0Qr/c7cb14935e8ecba0','--output','json')
save('security-groups.json','ec2','describe-security-groups','--filters','Name=vpc-id,Values=vpc-0e54772f53d5d7724','--output','json')
save('routes.json','ec2','describe-route-tables','--filters','Name=vpc-id,Values=vpc-0e54772f53d5d7724','--output','json')
save('instances.json','ec2','describe-instances','--filters','Name=tag:elasticbeanstalk:environment-name,Values=intex-web','Name=instance-state-name,Values=running','--output','json')
c=json.loads(aws('elasticbeanstalk','describe-configuration-settings','--application-name','INTEX','--environment-name','intex-web','--output','json'))
for x in c['ConfigurationSettings'][0]['OptionSettings']:
 if x['Namespace']=='aws:elasticbeanstalk:application:environment' and any(w in x['OptionName'].upper() for w in ['PASSWORD','SECRET','TOKEN','KEY']):
  raise SystemExit('Potential plaintext secret in EB config: '+x['OptionName'])
(out/'configuration-settings.json').write_text(json.dumps(c,indent=2))
print('Evidence collected; no plaintext secrets in normal Beanstalk environment properties.')
