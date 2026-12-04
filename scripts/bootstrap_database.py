# Prepares the live database so the website can sign in using its own database account.
"""Run once on the INTEX instance via SSM with temporary admin-secret read access.

Requires boto3 and psycopg[binary]. Arguments contain only resource identifiers,
never passwords. Remove temporary IAM access immediately after completion.
"""
import argparse
import json
import boto3
import psycopg
from psycopg import sql

parser = argparse.ArgumentParser()
parser.add_argument('--host', required=True)
parser.add_argument('--admin-secret', required=True)
parser.add_argument('--app-secret', required=True)
parser.add_argument('--ca', required=True)
args = parser.parse_args()
sm = boto3.client('secretsmanager', region_name='us-east-2')

# Reads a secret value from AWS Secrets Manager for database setup.
def secret(arn):
    return json.loads(sm.get_secret_value(SecretId=arn)['SecretString'])

admin = secret(args.admin_secret)
app = secret(args.app_secret)
assert admin['username'] == 'intex_admin'
assert app['username'] == 'intex_app'
with psycopg.connect(host=args.host, dbname='intex', user=admin['username'],
                     password=admin['password'], sslmode='verify-full',
                     sslrootcert=args.ca, connect_timeout=10) as conn:
    with conn.cursor() as cur:
        cur.execute('SELECT 1 FROM pg_roles WHERE rolname = %s', (app['username'],))
        if cur.fetchone() is None:
            cur.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION').format(
                sql.Identifier(app['username']), sql.Literal(app['password'])))
        cur.execute('REVOKE ALL ON DATABASE intex FROM PUBLIC')
        cur.execute('GRANT CONNECT, TEMPORARY ON DATABASE intex TO intex_app')
        cur.execute('REVOKE CREATE ON SCHEMA public FROM PUBLIC')
        # PostgreSQL requires SET ROLE membership to assign schema ownership.
        # Grant it only within this transaction, then remove it immediately.
        cur.execute('GRANT intex_app TO intex_admin WITH SET TRUE')
        cur.execute('CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION intex_app')
        cur.execute('REVOKE intex_app FROM intex_admin')
        cur.execute('ALTER ROLE intex_app IN DATABASE intex SET search_path = app, public')

with psycopg.connect(host=args.host, dbname='intex', user=app['username'],
                     password=app['password'], sslmode='verify-full',
                     sslrootcert=args.ca, connect_timeout=10) as conn:
    with conn.cursor() as cur:
        cur.execute('SELECT current_user, current_database(), ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')
        print(json.dumps({'verification': cur.fetchone()}))
        # Roll back this probe so the project starts without a test table.
        cur.execute('CREATE TABLE app.intex_connection_probe (id integer)')
        cur.execute('INSERT INTO app.intex_connection_probe VALUES (1)')
        cur.execute('SELECT id FROM app.intex_connection_probe')
        assert cur.fetchone() == (1,)
        conn.rollback()
print('Application login and encrypted read/write verified; no probe table retained.')
