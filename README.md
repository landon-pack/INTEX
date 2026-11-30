# INTEX

Node.js 24 and Express starter for AWS Elastic Beanstalk in **us-east-2 (Ohio)**.

Deployment URL: http://intex-web.eba-vpcjiskp.us-east-2.elasticbeanstalk.com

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

`knex` and `pg` connect to RDS PostgreSQL through `src/db.js`:

```js
const { getDb } = require('./src/db');
// Inside an async route:
const rows = await getDb()('your_table').select('*');
```

The database uses the `app` schema. Supply `DB_HOST`, `DB_PORT`, `DB_NAME`,
`DB_USER`, and `DB_PASSWORD` as environment variables. AWS supplies the last two
from Secrets Manager. Never commit their values. The RDS CA bundle is included
and server certificates are verified. `/health/ready` returns 200 only when a
real database query succeeds; `/health/live` remains independent of the database.
The homepage can run locally without a database. Private RDS connections from a
laptop require an authorized SSM tunnel; do not make the database public.

Compliance implementation and evidence status are tracked in `docs/handoff.html`.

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

The environment has one `t3.micro` (minimum 1, maximum 2), a dedicated ALB,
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

The custom domain and HTTPS are pending. Use only the test starter until HTTPS
is configured before collecting credentials or other sensitive application data.

## Infrastructure source

`python3 infra/build_template.py` regenerates `infra/foundation.json`.
The persistent CloudFormation stack intentionally does not own the disposable
Beanstalk environment, so terminating and restoring it does not drift that stack.

References: [VPC configuration](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/using-features.managing.vpc.html),
[restore a terminated environment](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/environment-management-rebuild.html),
[VPC pricing](https://aws.amazon.com/vpc/pricing/),
[load balancer pricing](https://aws.amazon.com/elasticloadbalancing/pricing/).
