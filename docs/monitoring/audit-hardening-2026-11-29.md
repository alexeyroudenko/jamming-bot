# Hardening после аудита (2026-11-29)

## Сделано

| Изменение | Зачем |
|-----------|--------|
| Jaeger `replicas: 0`, otel → `nop` | OOMKill / thrashing RAM на single-node |
| Redis PVC `redis-data` + AOF + maxmemory 384mb | Не терять RQ/state при рестарте |
| NodePort Jaeger удалён; metrics/rq-exporter LB → ClusterIP; proxy :5000 scale 0 | Закрыть публичные ops-порты |
| Ingress `rq-dashboard-ingress` + Middleware `rq-basic-auth` | basicAuth на RQ UI |
| bot-service liveness/readiness с реальным `sys.exit` | Раньше probe всегда был success |
| `image-analyze-service` в `.github/workflows/deploy.yml` | Образ обновлялся мимо CI |
| CronJob `tags-db-backup` → PVC `pg-backup-pvc` (ежедневно 03:17 UTC, keep 7d, deadline 2h) | Бэкап Postgres (~0.5–1+ Gi gzip) |

## Secret для RQ

```bash
PASS=$(openssl rand -base64 18)
HASH=$(openssl passwd -apr1 "$PASS")
kubectl -n jamming-bot create secret generic rq-dashboard-auth \
  --from-literal=users="ops:${HASH}" \
  --dry-run=client -o yaml | kubectl apply -f -
echo "rq user=ops password=$PASS"
```

## Вернуть Jaeger

1. В `deployment.yaml`: `jaeger.spec.replicas: 1`
2. В otel ConfigMap: `exporters: [otlphttp/jaeger]` вместо `[nop]`
3. Добавить Ingress + basicAuth (не NodePort)
4. `kubectl apply -f deployment.yaml` и rollout restart `otel-collector`
