# Collects database role and grant evidence for the deployment handoff.
import boto3,json,psycopg
from psycopg.rows import dict_row
a=json.loads(boto3.client('secretsmanager',region_name='us-east-2').get_secret_value(SecretId='intex/database/app')['SecretString'])
queries={
'roles':"SELECT rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls FROM pg_roles ORDER BY rolname",
'memberships':"SELECT r.rolname AS granted_role,m.rolname AS member,g.rolname AS grantor,a.admin_option,a.inherit_option,a.set_option FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.roleid JOIN pg_roles m ON m.oid=a.member JOIN pg_roles g ON g.oid=a.grantor ORDER BY 1,2",
'database':"SELECT datname,pg_get_userbyid(datdba) AS owner,datacl::text FROM pg_database WHERE datname=current_database()",
'schemas':"SELECT nspname,pg_get_userbyid(nspowner) AS owner,nspacl::text FROM pg_namespace WHERE nspname IN ('app','public') ORDER BY 1",
'relations':"SELECT n.nspname,c.relname,c.relkind,pg_get_userbyid(c.relowner) AS owner,c.relacl::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='app' AND c.relkind IN ('r','S','v','m','f') ORDER BY 1,2",
'default_acls':"SELECT pg_get_userbyid(defaclrole) AS role,COALESCE(n.nspname,'ALL') AS schema,defaclobjtype,defaclacl::text FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace",
'ssl':"SELECT ssl,version,cipher FROM pg_stat_ssl WHERE pid=pg_backend_pid()"
}
with psycopg.connect(host='intex-postgres.cpqsqyamci7a.us-east-2.rds.amazonaws.com',dbname='intex',user=a['username'],password=a['password'],sslmode='verify-full',sslrootcert='/tmp/intex-db-bootstrap/rds-ca.pem',row_factory=dict_row) as c:
 print(json.dumps({k:c.execute(v).fetchall() for k,v in queries.items()},default=str))
