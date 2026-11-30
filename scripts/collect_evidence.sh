#!/usr/bin/env bash
set -euo pipefail
export AWS_DEFAULT_REGION=us-east-2 AWS_PAGER=''
mkdir -p evidence
VPC_ID="vpc-0e54772f53d5d7724"
aws ec2 describe-subnets \
  --filters "Name=vpc-id,Values=$VPC_ID" \
  --query "Subnets[*].{Name:Tags[?Key=='Name']|[0].Value,SubnetId:SubnetId,AZ:AvailabilityZone,CIDR:CidrBlock,State:State}" \
  --output table | tee evidence/subnets.txt
aws ec2 describe-vpcs \
  --vpc-ids "$VPC_ID" \
  --query 'Vpcs[0].{VpcId:VpcId,IsDefault:IsDefault,PrimaryIPv4:CidrBlock,AssociatedIPv4CIDRs:CidrBlockAssociationSet[?CidrBlockState.State==`associated`].CidrBlock}' \
  --output json | tee evidence/vpc.json
# Saved configuration is exported after all final domain/database changes.
# It must contain secret references only, never plaintext credentials.
