# Painel admin (fase 1)

Painel web em `/admin` para administradores (`role = ADMIN` com MFA) da authentication_api gerenciarem Aplicações, Produtos, Clientes OAuth e Administradores.

Monorepo npm workspaces:

- `server/`: BFF Fastify 5 (TypeScript, ESM). Guarda a sessão no Postgres (tokens da auth cifrados com AES-256-GCM), aplica CSRF e repassa uma lista fechada de rotas à auth-api pela rede interna. Também serve os arquivos estáticos do painel.
- `web/`: SPA React/Vite (base `/admin/`).

## Variáveis de ambiente

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `AUTH_API_URL` | sim | - | URL interna da auth-api (no compose: `http://auth-api:3000`) |
| `DATABASE_URL` | sim | - | Postgres 16, ex. `postgres://user:pass@host:5432/db?sslmode=require` |
| `SESSION_KEY` | sim | - | 64 caracteres hex (32 bytes) para cifrar tokens. Gere com `openssl rand -hex 32` |
| `PORT` | não | `3200` | Porta HTTP |
| `TRUSTED_PROXY_CIDRS` | não | vazio | CIDRs/IPs de proxies confiáveis, separados por vírgula. Vazio = não confiar em `X-Forwarded-For`. O compose define `172.30.0.0/24` |
| `STATIC_DIR` | não | `./public` (`/app/public` na imagem) | Diretório do build do `web` |
| `SESSION_IDLE_MINUTES` | não | `30` | Expiração por inatividade |
| `SESSION_ABSOLUTE_HOURS` | não | `8` | Expiração absoluta desde o login |

`sslmode=require` na `DATABASE_URL` criptografa a conexão sem verificar a CA (certificado autoassinado do homolog); o `pg` recente trataria `require` como `verify-full`, por isso o servidor acrescenta `uselibpqcompat=true` (ver `server/src/db.ts`).

`req.ip` só usa `X-Forwarded-For` de proxies em `TRUSTED_PROXY_CIDRS` (percorre da direita e para no primeiro hop não confiável). O cabeçalho recebido é repassado à auth sem alteração; a auth aplica a própria lista de proxies confiáveis.

## Desenvolvimento local

```sh
npm ci
npm test            # server + web
npm run build       # tsc do server, tsc + vite do web
```

Para rodar o servidor, suba um Postgres e aponte as variáveis:

```sh
docker run -d --name admin-pg -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=admin -p 5432:5432 postgres:16-alpine
export DATABASE_URL=postgres://postgres:dev@localhost:5432/admin
export AUTH_API_URL=http://localhost:3000
export SESSION_KEY=$(openssl rand -hex 32)
export STATIC_DIR=web/dist
npm run build && node server/dist/main.js
```

As migrações em `server/migrations/` rodam na inicialização. Para desenvolver a interface, `npm run dev -w web` (o Vite faz proxy de `/admin/api` para `localhost:3200`).

Atenção: apontar `AUTH_API_URL` para a auth de homologação a partir do localhost não funciona. A auth fica na rede interna e o cookie de sessão é `Secure` (não é enviado em `http://localhost`). Use a `fake-auth` dos testes (`server/test/fake-auth.ts`) ou o ambiente implantado.

## Imagem

```sh
docker buildx build --platform linux/arm64 -t admin-panel:test .
```

O estágio de build roda na plataforma nativa do construtor (o resultado é JS/CSS independente de arquitetura; esbuild/vite quebram sob emulação QEMU); as dependências de produção são instaladas para `linux/arm64`. A imagem roda como `node`, expõe `3200` e tem `HEALTHCHECK` em `/admin/health`.

## Limitações conhecidas

- Rebaixamentos concorrentes de dois administradores podem passar a regra "último ADMIN" (corrida): é preciso uma trava de último admin na própria auth API.
- Sessões expiradas só são removidas do banco quando acessadas; não há limpeza periódica.
