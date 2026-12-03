# Assembles the IS 404 handoff from the architecture narrative and captured deployment evidence.
from pathlib import Path
import json, textwrap, html
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak, Table, TableStyle, Preformatted, Image, KeepTogether
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.graphics.shapes import Drawing, Rect, String, Line, Polygon
from reportlab.lib.utils import ImageReader
ROOT=Path('/Users/landonpack/Documents/ChatGPT/INTEX'); OUT=ROOT/'output/pdf'; E=OUT/'evidence'
styles=getSampleStyleSheet()
styles.add(ParagraphStyle(name='TitleX',fontName='Helvetica-Bold',fontSize=29,leading=33,textColor=colors.HexColor('#143d41'),spaceAfter=15))
styles.add(ParagraphStyle(name='SubX',fontName='Helvetica',fontSize=11,leading=16,textColor=colors.HexColor('#526369'),spaceAfter=14))
styles['Heading1'].textColor=colors.HexColor('#143d41');styles['Heading1'].fontSize=19;styles['Heading1'].leading=23
styles['Heading2'].textColor=colors.HexColor('#176d73');styles['Heading2'].spaceBefore=12
styles['BodyText'].fontSize=10;styles['BodyText'].leading=14;styles['BodyText'].spaceAfter=7
styles.add(ParagraphStyle(name='SmallX',fontSize=8,leading=11,spaceAfter=5))
styles.add(ParagraphStyle(name='CodeX',fontName='Courier',fontSize=7,leading=8,spaceAfter=6))
S=[]
def p(s,style='BodyText'):S.append(Paragraph(s,styles[style]))
def h(s):p(s,'Heading1')
def h2(s):p(s,'Heading2')
def bullet(s):p('• '+s)
def page():S.append(PageBreak())
def table(rows,widths):
 t=Table([[Paragraph(html.escape(str(c)),styles['SmallX']) for c in row] for row in rows],colWidths=widths,repeatRows=1,hAlign='LEFT');t.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#e1eeee')),('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBELOW',(0,0),(-1,0),.7,colors.HexColor('#176d73')),('BOTTOMPADDING',(0,0),(-1,-1),3),('TOPPADDING',(0,0),(-1,-1),3),('ROWBACKGROUNDS',(0,1),(-1,-1),[colors.white,colors.HexColor('#f5f8f8')])]));S.append(t)
def code(s,width=100):
 lines=[]
 for line in s.splitlines():lines.extend(textwrap.wrap(line,width=width,replace_whitespace=False,drop_whitespace=False) or [''])
 S.append(Preformatted('\n'.join(lines),styles['CodeX']))
def link(url,label=None):return '<link href="'+url+'" color="#176d73">'+html.escape(label or url)+'</link>'
D=json.loads((E/'database-permissions.json').read_text()); C=json.loads((E/'configuration-settings.json').read_text()); A=json.loads((E/'autoscaling.json').read_text())['AutoScalingGroups'][0]
p('SOLOMON RISE &amp; CARE','SubX');p('Infrastructure handoff\nIS 404 / INTEX'.replace('\n','<br/>'),'TitleX')
p('Prepared for the customer and IS404 evaluator<br/>December 2, 2026 | AWS US East (Ohio) | Account 246504784148','SubX')
p('<b>Website:</b> '+link('https://solomonriseandcare.3-07.is404.net'))
p('<b>Repository:</b> '+link('https://github.com/landon-pack/INTEX')+' (private; evaluator needs repository access)')
h2('Why the customer can trust this solution')
p('The application runs on managed AWS services inside a dedicated VPC whose address range is separate from the class lab. HTTPS protects browser traffic, and the private PostgreSQL database accepts connections only from the application security group with encrypted database sessions. Automated backups, health checks, and a tested CloudFormation networking template provide documented paths for maintenance and recovery. The design intentionally uses small instances and a single-AZ database to control cost, with those availability limits explained below.')
h2('Requirement map')
table([['Requirement','Implementation / evidence'],['Separate VPC','172.22.0.0/20; no overlap with 10.10.0.0/16. Full CloudShell results included.'],['Multi-AZ Beanstalk','ALB in us-east-2a and us-east-2b; application ASG spans both, min 1 / max 2.'],['Custom DNS and HTTPS','Custom hostname, ACM certificate, HTTPS 443 and HTTP 301 redirect.'],['Merged pull request','PR #8, codex/connect-rds into main, merged December 1, 2026.'],['RDS and secret-backed credentials','RDS PostgreSQL 18.3; DB_USER and DB_PASSWORD are Beanstalk Secrets Manager references.'],['Handoff documentation','Architecture, traffic, operations, roles/grants, costs, saved configuration and evidence follow.'],['Extra credit','29-resource VPC template instantiated successfully; test evidence and separate template supplied.']],[132,372])
p('Evidence was captured December 1-2, 2026. This is an infrastructure handoff, not a certification of every application feature. No passwords, password hashes, MFA seeds, or application records are included.','SmallX')
page();h('Architecture and traffic flow')
d=Drawing(504,390)
def box(x,y,w,hh,title,lines,fill='#edf5f5'):
 d.add(Rect(x,y,w,hh,fillColor=colors.HexColor(fill),strokeColor=colors.HexColor('#97b9bd'),radius=5));d.add(String(x+9,y+hh-17,title,fontName='Helvetica-Bold',fontSize=10,fillColor=colors.HexColor('#143d41')))
 for i,line in enumerate(lines):d.add(String(x+9,y+hh-32-i*13,line,fontName='Helvetica',fontSize=8.5))
def arrow(x1,y1,x2,y2):
 d.add(Line(x1,y1,x2,y2,strokeColor=colors.HexColor('#176d73'),strokeWidth=1.5));d.add(Polygon([x2,y2,x2-4,y2+7,x2+4,y2+7],fillColor=colors.HexColor('#176d73'),strokeColor=None))
box(120,340,264,46,'Internet clients + custom DNS',['HTTPS 443 / HTTP 80 redirects to HTTPS'])
d.add(Rect(0,0,504,325,fillColor=None,strokeColor=colors.HexColor('#176d73')));d.add(String(10,309,'INTEX VPC 172.22.0.0/20  |  Internet Gateway',fontName='Helvetica-Bold',fontSize=10))
d.add(String(16,286,'Availability Zone us-east-2a',fontName='Helvetica-Bold',fontSize=10));d.add(String(268,286,'Availability Zone us-east-2b',fontName='Helvetica-Bold',fontSize=10))
box(12,207,230,65,'Edge A: 172.22.0.0/26',['Public ALB node / HTTPS listener','TLS terminates at the ALB'])
box(262,207,230,65,'Edge B: 172.22.0.64/26',['Public ALB node / same logical ALB','ACM certificate for custom hostname'])
box(12,115,230,65,'App A: 172.22.2.0/24',['EC2 placement available as ASG scales','Public route; inbound HTTP only from ALB'])
box(262,115,230,65,'App B: 172.22.3.0/24',['Current EC2 t3.micro / NGINX + Node.js','ASG across A+B: min 1 / max 2'])
box(12,20,230,65,'Data A: 172.22.8.0/25',['Isolated DB subnet-group member','No active DB instance in this AZ'],'#f3f3ed')
box(262,20,230,65,'Data B: 172.22.8.128/25',['Private RDS PostgreSQL / db.t4g.micro','intex-postgres | TLS TCP 5432'],'#f3f3ed')
arrow(252,340,125,273);arrow(252,340,377,273);arrow(125,207,125,181);arrow(377,207,377,181);arrow(377,115,377,86)
S.append(d)
p('The ALB can route to healthy targets in either app subnet. The diagram shows current placement, not two active EC2 instances. Data subnets have only the VPC-local route. Edge and app subnets route 0.0.0.0/0 through the Internet Gateway; there is no NAT Gateway. An S3 gateway endpoint is associated with both app route tables.','SmallX')
for s in ['DNS resolves the custom hostname through a CNAME to the Beanstalk environment endpoint and its public ALB.','Port 80 returns HTTP 301 to HTTPS 443, preserving hostname, path and query. Port 443 negotiates TLS using the ACM certificate.','The ALB forwards HTTP port 80 inside the VPC to NGINX on EC2. NGINX proxies to Express on its configured application port. This hop is not TLS-encrypted.','Express uses Knex/pg to connect to RDS over TLS on port 5432. The instance obtains DB_USER and DB_PASSWORD through Beanstalk Secrets Manager environment properties; the RDS security group permits only the application security group.'] :bullet(s)
page();h('Security, reliability and scalability')
h2('Security features')
for s in ['Dedicated non-default VPC and separate INTEX resources and IAM roles; class-lab/CougarCalc resources are not reused.','ALB permits public HTTP/HTTPS. Application HTTP ingress is restricted to the ALB security group; RDS PostgreSQL ingress is restricted to the INTEX application security group. RDS has no public endpoint access.','RDS storage is encrypted and database connections use TLS with certificate verification in the Node.js database client. Browser TLS terminates at the ALB.','Secrets Manager holds application database credentials. Beanstalk properties contain secret ARNs and JSON key selectors instead of literal username/password values. The instance role reads only the application secret; temporary bootstrap access to the admin secret was removed.','GitHub Actions uses OIDC for temporary AWS credentials and a dedicated deployment role restricted to the INTEX main branch. The role has scoped write permissions plus broader read-only service metadata required by Beanstalk.','Application database login has no superuser, role-creation, database-creation, replication or RLS-bypass privileges. It owns the app schema for startup schema management; that is broader than a DML-only runtime account.'] :bullet(s)
h2('Reliability features')
for s in ['ALB spans two Availability Zones and health-checks /health/live; Auto Scaling can replace failed app instances in either app subnet. /health/ready additionally checks database connectivity.','RDS retains automated backups for seven days. Deletion protection is enabled; the database CloudFormation resource is configured to retain a final snapshot on deletion/replacement. Restore to a new instance and test before switching application endpoints.','Enhanced Beanstalk health and streamed CloudWatch logs support diagnosis. Logs retain seven days and are configured for deletion on environment termination.','Limits: current desired app capacity is one, RDS is Single-AZ, and AllAtOnce deployments can briefly interrupt service. This configuration does not promise zero downtime or automatic database AZ failover.'] :bullet(s)
h2('Scalability features')
for s in ['Application Auto Scaling is configured for one to two t3.micro instances across the two app subnets. Increase limits only after load testing and budget review.','The ALB distributes requests across healthy targets. Knex uses a bounded pool of up to five connections per app process.','RDS can be resized and storage expanded; Multi-AZ or read replicas are future options with additional cost. Before using multiple app instances for signed-in users or uploads, verify shared session/file storage in the current application release.'] :bullet(s)
page();h('Operations and troubleshooting')
h2('Routine checks')
for s in ['Open the custom HTTPS site and /health/ready. A 200 response with {"status":"ready"} confirms the application can query the database; /health/live alone confirms only process liveness.','In Elastic Beanstalk, select INTEX / intex-web and check environment health, Events and deployed application version. In EC2 Target Groups, confirm healthy targets and inspect failing health-check reasons.','Check GitHub Actions for the latest main-branch deployment. The expected version label includes the commit SHA; merge feature PRs into main to trigger automatic deployment. If a deploy fails, inspect its failing step before retrying.','In RDS, check intex-postgres status, free storage, CPU, connections and backup window. Review AWS costs regularly; unrelated CougarCalc charges are outside this project estimate.'] :bullet(s)
h2('When something fails')
table([['Symptom','Check / recovery'],['TLS or DNS failure','Check the custom CNAME, ACM certificate status and 443 listener. Retain the ACM DNS-validation CNAME for certificate renewal.'],['502 / 503 or unhealthy targets','Read Beanstalk Events and application/NGINX logs in CloudWatch. Check startup errors, target-group port 80, /health/live and security-group sources.'],['Readiness 503 / DB error','Check RDS availability, DB_HOST / DB_NAME / DB_PORT, environmentsecrets mappings, instance GetSecretValue permission, TLS CA bundle and DB security-group source. Refresh Beanstalk environment secrets after rotating credentials. Never log credentials.'],['Deployment failed','Read GitHub Actions logs and Beanstalk Events. Configuration-changing releases may need additional tightly scoped AWS permissions; normal code pushes use the existing workflow. Roll back using a known-good Beanstalk application version.'],['Data loss / bad migration','Stop affected writes, restore an RDS backup or snapshot to a new DB instance, validate data, then update DB_HOST and redeploy. No restore drill has been performed for this handoff.']],[117,387])
h2('pgAdmin and customer access')
p('For private administration, sign in with the personal AWS CLI profile and run an SSM remote-host port-forwarding session through the INTEX instance. Connect pgAdmin to localhost:5433, database intex, using the application login for schema/data work; reserve the master login for database administration. Keep the terminal open while pgAdmin is connected. Closing the tunnel does not affect the website. Use certificate-verified TLS for administrative connections where the client supports endpoint hostname plus loopback host address.')
code('aws ssm start-session --profile intex --region us-east-2 \\\n  --target i-0bf102c01cb261a2c \\\n  --document-name AWS-StartPortForwardingSessionToRemoteHost \\\n  --parameters \'{"host":["intex-postgres.cpqsqyamci7a.us-east-2.rds.amazonaws.com"],\n"portNumber":["5432"],"localPortNumber":["5433"]}\'')
p('Replace the instance ID after Beanstalk replaces an instance. The customer needs their own AWS/GitHub access; do not share administrator passwords. Secret values, account ownership and DNS control must be transferred through an authorized secure process.','SmallX')
page();h('Database roles and grants')
p('The following inventory was read from PostgreSQL catalogs, without selecting application records or authentication secrets. SQL roles are distinct from website staff roles (admin/editor/viewer).')
for s in ['<b>intex_app:</b> LOGIN and INHERIT. Explicit database grants: CONNECT and TEMPORARY on intex. Owns schema app and all listed application tables/sequences, so it has ownership-level DDL and object privileges there. No membership grants, no CREATE on database intex, and no SUPERUSER / CREATEDB / CREATEROLE / REPLICATION / BYPASSRLS.','<b>intex_admin:</b> LOGIN, INHERIT, CREATEDB and CREATEROLE; owns database intex, with CREATE / TEMPORARY / CONNECT. Member of rds_superuser (INHERIT and SET allowed; ADMIN option false). It is not a PostgreSQL superuser.','<b>PUBLIC:</b> no database privileges on intex; USAGE on public schema remains. CREATE on public was revoked. PUBLIC is an implicit group rather than a pg_roles row.','<b>pg_database_owner:</b> owns public schema with USAGE and CREATE; database ownership determines its implicit membership. No custom default ACL entries exist.','<b>rdsadmin:</b> AWS-managed login with SUPERUSER, CREATEDB, CREATEROLE, REPLICATION, INHERIT and BYPASSRLS. It is an internal service principal and is not an application credential.']:bullet(s)
h2('Reference documentation')
for url,label in [('https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/AWSHowTo.secrets.env-vars.html','Beanstalk environment variables from Secrets Manager'),('https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html','RDS TLS connections'),('https://www.postgresql.org/docs/18/predefined-roles.html','PostgreSQL 18 predefined roles'),('https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.PostgreSQL.CommonDBATasks.Roles.html','RDS PostgreSQL roles'),('https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html','RDS stop/start behavior')]:p(link(url,label),'SmallX')
page();h('Managed roles and membership grants')
p('All remaining roles below are NOLOGIN and have no SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS attribute. INHERIT is enabled except for rds_extension and rds_reserved. They have no explicit grants on the INTEX app objects; built-in capabilities remain governed by PostgreSQL/AWS. Membership grants are listed per recipient below.','SmallX')
for r in D['roles']:
 name=r['rolname']
 if name in ['intex_app','intex_admin','rdsadmin','pg_database_owner']:continue
 members=[m for m in D['memberships'] if m['member']==name]
 desc='No role memberships granted.'
 if members:
  desc='Granted roles: '+', '.join(m['granted_role'] for m in members)+'. '
  desc+='All allow INHERIT and SET; ADMIN option '+('true.' if all(m['admin_option'] for m in members) else 'false.')
 bullet('<b>'+name+'</b>: '+desc)
p('All explicit membership grants in this inventory were issued by rdsadmin. The complete machine-readable role attributes, memberships, schema ACLs and object ownership inventory are included in the evidence package.','SmallX')
page();h('Application object permissions')
p('Every object below is owned by intex_app. All have a NULL relacl, meaning default owner privileges with no additional explicit per-object ACL grants. For tables, ownership includes SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER and MAINTAIN privileges plus ownership control; for sequences it includes USAGE, SELECT and UPDATE. Ownership is intentionally scoped to this application schema, but permits destructive schema/data changes and is not a read-only account.')
from itertools import zip_longest
table([['Tables (independent list)','Sequences (independent list)']]+list(zip_longest([r['relname'] for r in D['relations'] if r['relkind']!='S'],[r['relname'] for r in D['relations'] if r['relkind']=='S'],fillvalue='')),[228,276])
p('Schema app has no explicit ACL beyond owner defaults. public schema ACL: pg_database_owner=USAGE,CREATE; PUBLIC=USAGE. Database intex ACL: intex_admin=CREATE,TEMPORARY,CONNECT; intex_app=TEMPORARY,CONNECT. No custom default grants were found.','SmallX')
page();h('Monthly AWS cost estimate')
p('<b>Budget range: $55-$80/month</b> with one app instance. Allow approximately <b>$70-$95/month</b> if two app instances run continuously. These are planning ranges in USD, not a quote or spending cap; heavy traffic, CPU bursting, backups or logs can exceed them.')
table([['Resource / assumption','Monthly estimate'],['1 x Linux t3.micro: 730 h x $0.0104','$7.59'],['1 x PostgreSQL db.t4g.micro: 730 h x $0.016','$11.68'],['ALB: 730 h x $0.0225','$16.43'],['ALB capacity: average 0-1 LCU x $0.008/h','$0-$5.84'],['Public IPv4: 2 ALB addresses + 1 EC2; 730 h x $0.005','$10.95'],['EC2 gp3 root disk: 10 GB x $0.08','$0.80'],['RDS gp3: 20 GB x $0.115','$2.30'],['Secrets Manager: 2 secrets x $0.40 plus low API usage','About $0.80'],['S3 artifacts, CloudWatch logs, transfer and backup allowance','$4-$20'],['One-instance subtotal before rounding','$54.55-$76.39'],['Extra app instance + 10 GB disk + public IPv4','About +$12.04']],[360,144])
h2('Assumptions and exclusions')
for s in ['730 hours per month; us-east-2 On-Demand pricing; no reserved commitments, taxes, promotional credits or Free Tier discounts assumed. Class-provided DNS has no added charge in this estimate.','Low classroom/demo traffic, at most one average ALB LCU, modest logs and artifacts, and no sustained surplus CPU-credit usage. Three public IPv4 addresses are assumed at baseline; ALB scale-out can change address usage.','RDS is Single-AZ, 20 GB gp3, with seven-day backups. Backup storage within the AWS included allowance is assumed; excess retained snapshots/backups cost extra.','No NAT Gateway, paid interface VPC endpoint, RDS Proxy or paid support plan. VPC, subnets, route tables, security groups, Internet Gateway and S3 gateway endpoint have no hourly resource fee; ordinary data transfer charges can still apply.','Beanstalk has no separate service charge. Standard non-exportable ACM public certificate usage with the ALB has no additional certificate charge. Unrelated lab/CougarCalc infrastructure and non-AWS services are excluded.','Terminating Beanstalk does not delete the separately managed RDS database, secrets, artifacts or retained backups. RDS stopping is temporary and AWS restarts it after seven days. Review all retained resources before assuming charges have stopped.']:bullet(s)
p('Compute and storage rates were retrieved from the AWS Price List API on December 2, 2026 (Ohio). Supporting pricing sources: '+link('https://aws.amazon.com/ec2/pricing/on-demand/','EC2')+', '+link('https://aws.amazon.com/rds/postgresql/pricing/','RDS PostgreSQL')+', '+link('https://aws.amazon.com/elasticloadbalancing/pricing/','ALB')+', '+link('https://aws.amazon.com/vpc/pricing/','IPv4')+', '+link('https://aws.amazon.com/secrets-manager/pricing/','Secrets Manager')+'.','SmallX')
page();h('Required evidence: RDS and GitHub')
p('AWS Aurora and RDS database list, filtered to intex-postgres. The console shows DB identifier, Available status, Instance role, PostgreSQL engine, and us-east-2b placement.')
img=E/'rds-databases.jpg';iw,ih=ImageReader(str(img)).getSize();S.append(Image(str(img),width=504,height=504*ih/iw))
h2('Merged feature branch into main')
p(link('https://github.com/landon-pack/INTEX/pull/8'))
table([['Field','Verified GitHub metadata'],['Title','Connect Express to private RDS PostgreSQL'],['Source branch','codex/connect-rds'],['Target branch','main'],['Status','Merged; closed'],['Merged at','2026-12-01 19:53:07 UTC'],['Merge commit','b90c0447a2d0259b4a9d896b8d6af26ca46e7a48']],[125,379])
h2('HTTPS and database readiness')
p('December 2, 2026 verification: HTTP request to /health/ready?handoff=404 returned 301 with the same hostname, path and query on HTTPS port 443. HTTPS /health/ready returned 200 and {"status":"ready"}. Standard certificate verification was enabled; no insecure curl option was used.')
p('Complete HTTP response headers and readiness JSON are included in the evidence ZIP.','SmallX')
page();h('Required evidence: CloudShell')
p('Executed in AWS CloudShell, us-east-2, with the INTEX VPC ID. Full outputs appear below. SHA-256 hashes of the locally packaged outputs match the files produced in CloudShell, confirming byte-for-byte preservation.')
code('VPC_ID="vpc-0e54772f53d5d7724"\n\naws ec2 describe-subnets --filters "Name=vpc-id,Values=$VPC_ID" \\\n  --query "Subnets[*].{Name:Tags[?Key==\'Name\']|[0].Value,SubnetId:SubnetId,AZ:AvailabilityZone,CIDR:CidrBlock,State:State}" \\\n  --output table')
code((E/'subnets.txt').read_text())
code('aws ec2 describe-vpcs --vpc-ids "$VPC_ID" \\\n  --query \'Vpcs[0].{VpcId:VpcId,IsDefault:IsDefault,PrimaryIPv4:CidrBlock,AssociatedIPv4CIDRs:CidrBlockAssociationSet[?CidrBlockState.State==`associated`].CidrBlock}\' \\\n  --output json')
code((E/'vpc.json').read_text())
p('The sole associated range is 172.22.0.0/20 (172.22.0.0 through 172.22.15.255). It contains no address in the prohibited 10.10.0.0 through 10.10.255.255 lab range.')
page();h('Full Beanstalk Saved Configuration')
p('Saved configuration name: <b>intex-handoff-20261201</b>. Retrieved verbatim from the regional Beanstalk bucket, resources/templates/INTEX/intex-handoff-20261201. The full file text follows; long lines may wrap visually. Secret ARNs are references, not secret values.')
code((E/'intex-handoff-20261201.cfg.yml').read_text(),100)
p('Recreation note: this saved configuration references account-specific VPC, subnet, security-group, role, secret and certificate IDs. Replace those references in a customer account. Preserve the application bundle\'s .ebextensions/https.config as well: the HTTP-to-HTTPS listener resource override lives there and is not fully represented by the Saved Configuration file.','SmallX')
page();h('Extra credit: reproducible VPC')
p('The supplied <b>intex-vpc-cloudformation.json</b> recreates the foundational network with no dependencies on this account\'s resource IDs. It selects the first two available AZs in the destination region. The customer must choose a region with at least two AZs and verify that 172.22.0.0/20 will not conflict with any network they plan to connect.')
for s in ['One VPC with DNS support and DNS hostnames enabled; one Internet Gateway and attachment.','Six subnets across two AZs: two edge /26, two application /24 and two isolated data /25 subnets. Each subnet has its own route table and association; edge/app default routes use the Internet Gateway.','An S3 gateway endpoint associated with the app route tables. No NAT Gateway is created.','Three security groups: public ALB ingress on 80/443, application HTTP ingress only from the ALB group, and database PostgreSQL ingress only from the application group.','Outputs expose VPC, subnet and security-group IDs for subsequent customer deployments. No EC2, ALB, database, IAM role or GitHub integration is created by this foundational template.']:bullet(s)
h2('Functional test')
p('AWS CloudFormation accepted the template and created temporary stack intex-vpc-validation-20261201 in us-east-2 with <b>CREATE_COMPLETE</b>. All 29 resources reached CREATE_COMPLETE. The validation stack was isolated from the live application and its DELETE_COMPLETE status was verified on December 2, 2026. This demonstrates a complete instantiation in the current AWS account; a second customer account was not available for testing.')
h2('Customer recreation instructions')
for s in ['Sign in to the customer AWS account. Open CloudFormation in a region with two or more AZs and choose Create stack / With new resources / Upload a template file.','Upload intex-vpc-cloudformation.json and choose a stack name. Review the network access rules and create the stack. No IAM capability acknowledgment should be needed because the template contains only EC2 networking resources.','Wait for CREATE_COMPLETE. Record Outputs. Configure Beanstalk to use the two application subnets and the two edge load-balancer subnets; configure the RDS subnet group with both data subnets.','Create customer-specific IAM roles, Secrets Manager values, database, certificate, DNS and deployment integration separately. Adapt the supplied Beanstalk configuration IDs and retain the HTTPS redirect bundle configuration.','For a disposable network-only test, delete the stack after inspection. For a real deployment, first remove dependent compute, load balancer and DB resources; do not delete a production VPC without a migration and backup plan.']:bullet(s)
p('Template and evidence are supplied beside this PDF. The ZIP contains the exact Saved Configuration, original CloudShell outputs, screenshot, role/grant inventory, pricing evidence and CloudFormation creation/cleanup records.','SmallX')
def footer(c,doc):
 c.setStrokeColor(colors.HexColor('#cadada'));c.line(42,38,570,38);c.setFont('Helvetica',8);c.setFillColor(colors.HexColor('#526369'));c.drawString(42,25,'SOLOMON RISE & CARE | IS404 INFRASTRUCTURE HANDOFF');c.drawRightString(570,25,str(doc.page))
doc=SimpleDocTemplate(str(OUT/'INTEX-IS404-Handoff.pdf'),pagesize=(612,792),rightMargin=54,leftMargin=54,topMargin=44,bottomMargin=52,title='INTEX IS404 Infrastructure Handoff',author='Landon Pack / INTEX')
doc.build(S,onFirstPage=footer,onLaterPages=footer)
print(OUT/'INTEX-IS404-Handoff.pdf')
