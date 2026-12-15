# Local dependencies

```bash
docker compose -f deploy/compose/docker-compose.yml up -d
```

提供：

- Postgres `localhost:5432`，用户/密码/库均为 `deos`。
- Redis `localhost:6379`。

这些只是本地开发依赖；试点环境必须使用独立实例、强密码与 KMS/Vault。
