# OpenTelemetry Gateway on Amazon EKS — Monitoring Your Observability Pipeline

Manifests to deploy an agent-to-gateway OpenTelemetry pipeline on Amazon EKS that exports
metrics to Amazon CloudWatch via the native OTLP endpoint (SigV4), and self-monitors the
gateway ("monitor the monitoring"). The gateway also includes traces and logs pipelines,
ready for when you extend the deployment in Part 2 of the blog series — they are idle and
do not require any additional setup for a metrics-only (Part 1) deployment.

Pattern: **application → node-local OTel agent (DaemonSet) → OTel gateway (Deployment) →
CloudWatch native OTLP**. The CloudWatch Observability EKS add-on runs alongside for
infrastructure Container Insights.

## Files

| File | What it is |
|------|------------|
| `agent.yaml` | Self-managed OTel Collector **agent** (DaemonSet): OTLP receiver → `memory_limiter` + `k8s_attributes` + `batch` → forwards to the gateway. Includes ServiceAccount, k8s_attributes RBAC, and Service. |
| `gateway.yaml` | OTel Collector **gateway** (Deployment ×2 + Service): OTLP + Prometheus self-scrape receivers → `memory_limiter` + `batch` → `otlphttp/metrics` to CloudWatch; `otlphttp/traces` and `otlphttp/logs` pipelines are present but idle until the agent is extended in Part 2. `health_check` on :13133; self-telemetry on :8888. Contains `<ACCOUNT_ID>` and `<REGION>` placeholders. |
| `dashboard.json` | CloudWatch dashboard body (`OTel-Gateway-Pipeline-Health`) — throughput, export success vs failure, queue utilization, refused metrics. Uses PromQL `chart` widgets. The `region` field in each widget is set to `us-east-1`; the deploy step below substitutes your Region automatically. |
| `networkpolicy.yaml` | Two Kubernetes **NetworkPolicies** restricting OTLP ingress: the gateway accepts 4317/4318 only from pods labelled `app: otel-agent` in the `otel-agent` namespace; the agent accepts from your application namespaces. Health/metrics ports (13133/8888) stay open for probes and scraping. Enforcement requires the VPC CNI network policy controller. |
| `multicluster-samevpc/` | Reference sample for the "Scaling to multiple clusters" section: a hub-cluster internal-NLB Service (`gateway-nlb-service.yaml`) and a spoke-cluster agent (`agent-remote.yaml`) that forwards across the VPC to a shared gateway. See its own README. |

## Prerequisites

- Amazon EKS cluster running Kubernetes 1.31 or later.
- OIDC provider configured for IAM Roles for Service Accounts (IRSA).
- An IAM role `OTelGatewayRole` for the gateway ServiceAccount with `CloudWatchAgentServerPolicy`
  attached (trust policy scoped to `system:serviceaccount:otel-gateway:otel-gateway`).
  This policy is sufficient for a metrics-only deployment.
- The CloudWatch Observability EKS add-on installed (its service account also needs
  `CloudWatchAgentServerPolicy` via IRSA or EKS Pod Identity).
- Network egress from the cluster to `monitoring.<region>.amazonaws.com` (HTTPS/443) —
  via NAT gateway or a CloudWatch VPC interface endpoint.

### Additional prerequisites for traces and logs (Part 2 only)

These are only needed when you extend the agent to forward traces and logs in Part 2.
The gateway starts and exports metrics correctly without them.

- **CloudWatch Transaction Search enabled** in the account and Region. The OTLP traces
  endpoint rejects spans until Transaction Search is turned on. Enable it in the CloudWatch
  console under **Settings → Transaction Search**.
- **Log group and stream** created before the first logs are exported:
  ```bash
  aws logs create-log-group --region $REGION --log-group-name /otel/application
  aws logs create-log-stream --region $REGION \
    --log-group-name /otel/application --log-stream-name gateway
  ```
- **Scoped inline policy** attached to `OTelGatewayRole` for X-Ray write and log stream
  creation (see [IAM inline policy for traces and logs](#iam-inline-policy-for-traces-and-logs)):
- Network egress to `xray.<region>.amazonaws.com` and `logs.<region>.amazonaws.com` (HTTPS/443).

### IAM inline policy for traces and logs

`CloudWatchAgentServerPolicy` does not include X-Ray write permissions. Attach this
scoped inline policy to `OTelGatewayRole` before forwarding traces and logs:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "xray:PutTraceSegments",
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "logs:PutLogEvents",
        "logs:CreateLogStream"
      ],
      "Resource": "arn:aws:logs:<REGION>:<ACCOUNT_ID>:log-group:/otel/application:*"
    }
  ]
}
```

Scope `logs:PutLogEvents` to the specific log group ARN so the gateway role cannot
write to unintended log groups in the account.

## Deploy

> Review these manifests before applying. Pin to a release tag/commit rather than `main`
> so your steps stay reproducible.

```bash
# Set your variables
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
REGION=us-east-1   # change to your AWS Region

# 1) Gateway (substitute account ID and Region)
curl -sSL https://raw.githubusercontent.com/aws-observability/observability-best-practices/main/sandbox/otel-gateway-deployment/gateway.yaml \
  | sed -e "s/<ACCOUNT_ID>/$ACCOUNT_ID/g" -e "s/<REGION>/$REGION/g" \
  | kubectl apply -f -

# 2) Agent tier (no placeholders)
kubectl apply -f https://raw.githubusercontent.com/aws-observability/observability-best-practices/main/sandbox/otel-gateway-deployment/agent.yaml

# 2b) (Optional) Restrict OTLP ingress with NetworkPolicies. Edit the application
#     namespace selector in the file to match your workload namespaces first.
#     Enforcement requires the VPC CNI network policy controller (on by default in EKS Auto Mode).
kubectl apply -f https://raw.githubusercontent.com/aws-observability/observability-best-practices/main/sandbox/otel-gateway-deployment/networkpolicy.yaml

# 3) Point your workloads at the node-local agent (SDK env vars)
#    OTEL_EXPORTER_OTLP_ENDPOINT = http://$(NODE_IP):4317   (NODE_IP from downward API status.hostIP)
#    or the agent Service: otel-agent.otel-agent.svc.cluster.local:4317

# 4) Dashboard (substitutes the Region in each widget)
aws cloudwatch put-dashboard --region $REGION \
  --dashboard-name OTel-Gateway-Pipeline-Health \
  --dashboard-body "$(curl -sSL https://raw.githubusercontent.com/aws-observability/observability-best-practices/main/sandbox/otel-gateway-deployment/dashboard.json | sed "s/us-east-1/$REGION/g")"
```

> **Tip — local clone:** `sed -e "s/<ACCOUNT_ID>/$ACCOUNT_ID/g" -e "s/<REGION>/$REGION/g" gateway.yaml | kubectl apply -f -`
> and `aws cloudwatch put-dashboard --region $REGION --dashboard-name OTel-Gateway-Pipeline-Health --dashboard-body "$(sed "s/us-east-1/$REGION/g" dashboard.json)"`.

## Verify

```bash
kubectl get pods -n otel-gateway     # 2/2 Running
kubectl get pods -n otel-agent       # one per node, Running
# Then query the gateway's own metrics in CloudWatch Query Studio (PromQL):
#   rate(otelcol_receiver_accepted_metric_points[5m])
#   rate(otelcol_exporter_sent_metric_points[5m])
```

Once you extend the agent to forward traces and logs in Part 2:

```promql
# Trace throughput
rate(otelcol_receiver_accepted_spans[5m])
rate(otelcol_exporter_sent_spans[5m])

# Log throughput
rate(otelcol_receiver_accepted_log_records[5m])
rate(otelcol_exporter_sent_log_records[5m])
```

## Alarms (PromQL — create in the CloudWatch console; queries return a single series)

- Queue saturation: `max(otelcol_exporter_queue_size / otelcol_exporter_queue_capacity) > 0.8`
- Export failures: `sum(rate(otelcol_exporter_send_failed_metric_points[5m])) > 0`
- Memory limiter (refused): `sum(rate(otelcol_receiver_refused_metric_points[5m])) > 0`

## Cleanup

```bash
kubectl delete namespace otel-agent
kubectl delete namespace otel-gateway
aws cloudwatch delete-alarms --alarm-names "OTelGateway-QueueSaturation" "OTelGateway-ExportFailures"
aws cloudwatch delete-dashboards --dashboard-names "OTel-Gateway-Pipeline-Health"
# If you created the log group for Part 2:
# aws logs delete-log-group --region $REGION --log-group-name /otel/application
```
