# INTEX

Node.js 24 and Express starter for AWS Elastic Beanstalk in **us-east-2 (Ohio)**.

Deployment URL: https://solomonriseandcare.3-07.is404.net

Provisioned VPC: `vpc-0e54772f53d5d7724`. Beanstalk environment ID: `e-px9qjcrhrq`.

## Develop

```sh
npm ci
npm test
npm start
```

Open http://localhost:3000. `/health/live` returns HTTP 200. Beanstalk supplies `PORT`.

For acceptance testing, the staff login supports one explicitly enabled administrator
account that skips MFA. Set all three environment properties before starting the app:
`TEST_ADMIN_MFA_BYPASS=true`, `TEST_ADMIN_USERNAME`, and `TEST_ADMIN_PASSWORD`.
Remove the three properties when testing is complete; the bypass is disabled when
any property is absent. Never commit the password.

The public Impact Map uses Google Maps when these environment values are set:

```powershell
$env:GOOGLE_MAPS_API_KEY = "your restricted browser key"
npm start
```

Create a Google Cloud project, enable Maps JavaScript API, Geocoding API, and billing,
then create a restricted browser key. The field app uses reverse geocoding to turn
GPS coordinates into a city name. Allow both Maps JavaScript API and Geocoding API
for that key. Google bills geocoding requests separately. Local development uses
Google's demo map ID automatically.
In Beanstalk, also set `GOOGLE_MAPS_MAP_ID` to a JavaScript map ID created for the
production site. Restrict the browser key to the Maps JavaScript API, Geocoding API,
and the site's HTTP referrers. The key appears in the browser because Google Maps
loads in the page, so the restrictions are important; do not commit the key. Without the required key
(or the production map ID), the Impact page keeps its illustrated map and visit list.
See Google's
[API key setup](https://developers.google.com/maps/documentation/javascript/get-api-key),
[Advanced Markers setup](https://developers.google.com/maps/documentation/javascript/advanced-markers/start),
and [current pricing](https://developers.google.com/maps/billing-and-pricing/pricing).

Admin-only **Potential partners** uses Gemini on the server. Set a Gemini API key
(do not commit it) and restart:

```powershell
$env:GEMINI_API_KEY = "your Gemini API key"
npm start
```

Create the key in Google AI Studio, restrict it, and store `GEMINI_API_KEY` in
Beanstalk for production. Optional `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`
(free-tier Flash-Lite). Partner search does not use Google Search grounding, which
the free tier does not allow on Gemini 3.
The key never appears in the browser. Staff with the admin role can open
`/admin/partners`; other staff roles cannot.

The staff **Newsletters** tab uses the same server-side Gemini key to create a
reviewable draft for the previous complete week. Staff review and send drafts
manually; sending requires the existing `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASSWORD`, and `MAIL_FROM` settings. Set `PUBLIC_SITE_URL` in Beanstalk to
`https://solomonriseandcare.3-07.is404.net` so scheduled staff reminder emails
contain links back to the right inquiry record.

The homepage renders `views/index.ejs`. Add routes in `server.js` and render other
templates with `res.render('template-name', { /* template data */ })`. Form and JSON
request bodies are available as `req.body`.

## Shared field photos

Multer receives each field photo. Without `FIELD_PHOTO_BUCKET`, the app keeps the
photo in the local `public/uploads/field` folder, so another computer cannot see
that file. The foundation template can create a private S3 bucket and grant the
Beanstalk instance role access. Update the `intex-foundation` stack from an
authenticated AWS shell with:

```sh
aws cloudformation deploy --stack-name intex-foundation --template-file infra/foundation.json --capabilities CAPABILITY_NAMED_IAM --region us-east-2
```

Then set the Beanstalk environment property `FIELD_PHOTO_BUCKET` to the
`FieldPhotoBucket` stack output and deploy the app. The bucket blocks public
access; impact-map images are served with short-lived links only after the entry
is approved and its photo consent is still active. Local development uses the
same bucket only when `FIELD_PHOTO_BUCKET` is set and the developer has AWS
credentials with access to that bucket. To migrate photos already on one computer,
run `node scripts/migrate-field-photos-to-s3.js` there with the shared PostgreSQL
settings, `FIELD_PHOTO_BUCKET`, and AWS credentials set. It skips files that are
not present on that computer.

The Pages editor uses the same private bucket when `FIELD_PHOTO_BUCKET` is configured.
Page images are stored under `uploads/field/page-media/` and served at their existing
`/uploads/pages/` URLs. The instance role already grants access to that bucket
prefix. After deploying, use a host with access to PostgreSQL and S3 to run
`node scripts/migrate-page-photos-to-s3.js [legacy-image-directory]`. The script
copies older images from PostgreSQL or the provided directory while keeping their
URLs. It reports missing originals that need to be recovered or re-uploaded.

`knex` and `pg` are installed for your Supabase PostgreSQL database. Once you have
your connection string, supply it as a `DATABASE_URL` environment variable and
initialize Knex in your database module:

```js
const db = require('knex')({
  client: 'pg',
  connection: process.env.DATABASE_URL,
  pool: { min: 0, max: 5 },
});
```

Keep the connection string out of source control. The starter does not connect
to a database yet, so it runs before Supabase is configured. No RDS database was
provisioned.

## Deployment

Push to `main` to run tests and deploy to **intex-web** in the **INTEX** application.
Pull requests run tests only. GitHub Actions uses OIDC and the `intex-github-deploy`
role; there are no AWS access keys in GitHub. Only this repository's `main` branch
can assume the role. See `.github/workflows/deploy.yml`.

The OIDC trust subject includes GitHub's immutable owner/repository IDs:
`repo:landon-pack@144623398/INTEX@1470457180:ref:refs/heads/main`.

`npm run bundle` creates `dist/intex.zip`. The bundler includes only runtime files
and approved runtime directories; extend `ALLOWED_FILES`/`ALLOWED_DIRS` in
`scripts/bundle.py` when adding a new application directory. Never commit secrets.

## Independent network

INTEX has its own compute, VPC, subnets, routes, security groups, and IAM roles.
No CougarCalc environment, network, or role is reused. Beanstalk also uses its
standard account/region S3 bucket internally; INTEX runtime files occupy separate
paths there. The GitHub role can inspect account infrastructure metadata and list
that regional bucket, while its file-content access is scoped to INTEX paths.
The foundation stack is **intex-foundation**. The VPC is **172.22.0.0/20**.

| Tier | us-east-2a | us-east-2b | Routing |
| --- | --- | --- | --- |
| Load balancer | 172.22.0.0/26 | 172.22.0.64/26 | Dedicated route tables to new Internet Gateway |
| Application | 172.22.2.0/24 | 172.22.3.0/24 | Dedicated Internet Gateway routes plus S3 gateway endpoint |
| Future database | 172.22.8.0/25 | 172.22.8.128/25 | Local-only routes; no Internet default route |

The main route table stays local-only. The app uses a public IPv4 address for
outbound npm/AWS access, but inbound HTTP is allowed only from the load balancer's
security group. There is no inbound SSH. Session Manager uses a dedicated INTEX
instance role. No NAT gateway or database is provisioned.

Compared with Lab 5's `10.10.0.0/16` and four-subnet layout, INTEX has a smaller
VPC address allocation, six manually sized subnets, separate edge/app placement,
six explicit tier/AZ route tables, and an app-only S3 route. This is an independent
design; instructor acceptance of the project's rubric must still be checked.

New roles: `intex-beanstalk-service`, `intex-beanstalk-instance`, and
`intex-github-deploy`. The first two use the relevant AWS-managed Beanstalk/SSM
policies; the GitHub role is limited to INTEX deployment and its artifact prefix.
Deployment-control permissions use broader action groups for INTEX's own Auto
Scaling group and Beanstalk CloudFormation stack. EC2, Auto Scaling, and load
balancer metadata reads are account-wide; role passing is limited to the two
INTEX service/instance roles. The GitHub role has no general IAM administration
permission, and its OIDC trust remains limited to this repository's main branch.

## Cost and availability

The environment has one `t3.micro` (minimum and maximum both 1), a dedicated ALB,
a 10 GiB gp3 root volume, and seven-day logs deleted on environment termination.
Deployments use AllAtOnce: expect brief downtime. The subnet layout supports two
AZs, but one instance is not a highly available application.

The main ongoing charges are EC2, ALB, public IPv4, storage, logs, and traffic.
Extra subnets/route tables do not add hourly charges. No paid NAT gateway is used.
AWS credits may offset charges; do not assume the deployment is free.

## Terminate now, restore Monday

1. The configuration is already saved as **intex-ready** under the INTEX application.
2. Terminate **only intex-web**. Keep the INTEX application, application versions,
   artifact bucket, foundation stack, VPC, and roles.
3. Confirm the environment's EC2 instance, ALB, and Auto Scaling group disappear.
   S3 artifacts remain and may incur small storage charges.
4. On Monday, November 30, 2026, use Elastic Beanstalk's **Restore terminated
   environment** action and wait for Ready/Green. Keep its name `intex-web`.
5. Push to `main`, or manually run **Test and deploy INTEX** in GitHub Actions.

The CI workflow deliberately fails with an explanation when the environment is
terminated; it cannot create paid infrastructure. Restoring the environment does
not automatically trigger GitHub Actions.

If restoration is unavailable, run `scripts/create_environment.py` from the
project directory in authenticated Ohio CloudShell after installing dependencies
and bundling. It checks the account and foundation, refuses to replace a live
environment, and uses the foundation outputs to create a replacement. The
recorded platform version must still be supported when recreating it.
If recreation produces a different environment ID, update the GitHub role's
regional S3 environment-folder and Beanstalk CloudFormation stack permissions in
`infra/build_template.py` and deploy the foundation template before running CI.

HTTPS uses an ACM certificate on the ALB. Port 80 redirects to HTTPS
while preserving the original hostname, path, and query. Keep the DNS validation CNAME for
automatic certificate renewal. `.ebextensions/https.config` preserves both
listeners across deployments; the foundation permits public ports 80 and 443.
The certificate ARN is account/region-specific and must be replaced for a customer deployment.

## Infrastructure source

`python3 infra/build_template.py` regenerates `infra/foundation.json`.
The persistent CloudFormation stack intentionally does not own the disposable
Beanstalk environment, so terminating and restoring it does not drift that stack.

References: [VPC configuration](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/using-features.managing.vpc.html),
[restore a terminated environment](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/environment-management-rebuild.html),
[VPC pricing](https://aws.amazon.com/vpc/pricing/),
[load balancer pricing](https://aws.amazon.com/elasticloadbalancing/pricing/).

## PostgreSQL with Knex

The RDS database is managed independently by the `intex-database` CloudFormation stack (`infra/database.json`), so terminating Beanstalk does not delete it. It uses encrypted storage, seven-day backups, TLS connections, and isolated INTEX data subnets. Only the INTEX application security group can reach PostgreSQL on port 5432.

Routes can use the shared connection pool:

```js
const { getDb } = require('./src/db');
// Once your team creates the table:
const rows = await getDb()('your_table').select('*');
```

Tables belong in the `app` schema, which is first in the connection search path. The application login `intex_app` owns that schema and can create/query/update its tables; it has no superuser, role-creation, database-creation, or replication privileges. `intex_admin` is reserved for database administration.

Beanstalk provides `DB_HOST`, `DB_PORT`, and `DB_NAME` as environment properties. `DB_USER` and `DB_PASSWORD` use the `aws:elasticbeanstalk:application:environmentsecrets` namespace, referencing the `username` and `password` fields of the `intex/database/app` secret. Never commit credentials. After changing credentials, synchronize the database login and secret, then restart the Beanstalk app to refresh environment values. See [AWS environment secret documentation](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/AWSHowTo.secrets.env-vars.html).

`/health/live` checks that Express is running. `/health/ready` performs a database query and returns 200 when connected, or a generic 503 without exposing connection details. The Knex pool is limited to five connections per process and validates the RDS server certificate using the included regional CA bundle.

For initial provisioning, create the database stack with the existing INTEX VPC, two data subnets, application security group, and instance role parameters. Run `scripts/bootstrap_database.py` on an INTEX instance with temporary access to the RDS admin secret, then remove that temporary permission. The script creates the restricted application login and verifies TLS and write access in a rolled-back transaction. It does not create project tables or import business data.
