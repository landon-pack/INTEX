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

The homepage renders `views/index.ejs`. Add routes in `server.js` and render other
templates with `res.render('template-name', { /* template data */ })`. Form and JSON
request bodies are available as `req.body`.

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

Keep the connection string out of source control. The app can start without a
database connection. No RDS database was provisioned with the starter.

### University project board

The board is at `/university-projects`. Run the SQL below once in the team's PostgreSQL database, then set `DATABASE_URL` before starting
the app. With no connection configured, the board displays an empty list.

The reviewer screen is at `/university-projects/staff`. The app must set
`SESSION_SECRET` and its staff login must populate `req.session.user` with a
trusted `id` and `role` (`admin` or `editor`). Staff can post or close projects,
score applications, approve teams, and record milestone funding releases after
reviewing reports. Staff handle payment outside the app. Teams receive an
application code after submitting and use it to check status and submit reports.

The board follows the same Express, EJS, and Knex flow as a basic database-backed
page. The JavaScript routes are in `server.js`. The board uses `views/index.ejs`, and staff review uses `views/admin.ejs`.
On a GET, the route reads rows with Knex and passes them to `res.render()` so
EJS can generate HTML. On a POST, Express reads the form fields from `req.body`,
the route validates them and saves to PostgreSQL, and the browser is redirected
to a GET page. The application POST shows a receipt with the team's access code.
The SQL below defines the tables and their relationships.

```sql
BEGIN;

CREATE TABLE university_project (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title text NOT NULL,
  problem text NOT NULL,
  is_open boolean NOT NULL DEFAULT false
);

CREATE TABLE university_application (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES university_project,
  team_name text NOT NULL,
  university text NOT NULL,
  email text NOT NULL,
  proposal text NOT NULL,
  consent_at timestamptz NOT NULL DEFAULT now(),
  access_digest text NOT NULL UNIQUE,
  impact smallint CHECK (impact BETWEEN 1 AND 5),
  feasibility smallint CHECK (feasibility BETWEEN 1 AND 5),
  local_fit smallint CHECK (local_fit BETWEEN 1 AND 5),
  reviewed_by text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  UNIQUE (project_id, email)
);

CREATE TABLE university_milestone (
  application_id integer NOT NULL REFERENCES university_application,
  position smallint NOT NULL CHECK (position > 0),
  title text NOT NULL,
  award_sbd integer NOT NULL CHECK (award_sbd > 0),
  report text,
  report_revision integer NOT NULL DEFAULT 0,
  reported_at timestamptz,
  released_at timestamptz,
  released_by text,
  PRIMARY KEY (application_id, position),
  CHECK (released_at IS NULL OR reported_at IS NOT NULL)
);

COMMIT;
```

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
