# Collects pricing inputs used for the infrastructure cost estimate.
import subprocess,json,pathlib
queries=[('EC2 t3.micro','AmazonEC2',{'instanceType':'t3.micro','operatingSystem':'Linux','tenancy':'Shared','preInstalledSw':'NA','capacitystatus':'Used','location':'US East (Ohio)'}),('RDS db.t4g.micro','AmazonRDS',{'instanceType':'db.t4g.micro','databaseEngine':'PostgreSQL','deploymentOption':'Single-AZ','location':'US East (Ohio)'}),('EBS gp3','AmazonEC2',{'volumeApiName':'gp3','location':'US East (Ohio)'}),('RDS gp3','AmazonRDS',{'databaseEngine':'PostgreSQL','volumeType':'General Purpose-GP3','deploymentOption':'Single-AZ','location':'US East (Ohio)'})]
out={}
for name,service,attrs in queries:
 f=[{'Type':'TERM_MATCH','Field':k,'Value':v} for k,v in attrs.items()]
 raw=subprocess.check_output(['aws','--profile','intex','--region','us-east-1','pricing','get-products','--service-code',service,'--filters',json.dumps(f),'--output','json','--no-cli-pager'],text=True)
 products=[json.loads(x) for x in json.loads(raw)['PriceList']]; rows=[]
 for p in products:
  for term in p.get('terms',{}).get('OnDemand',{}).values():
   for rate in term['priceDimensions'].values():rows.append({'description':rate['description'],'unit':rate['unit'],'USD':rate['pricePerUnit']['USD'],'sku':p['product']['sku']})
 out[name]=rows
pathlib.Path('output/pdf/evidence/pricing.json').write_text(json.dumps(out,indent=2));print(json.dumps(out,indent=2))
