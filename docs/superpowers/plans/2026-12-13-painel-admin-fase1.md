# Painel admin — Fase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Painel em `https://<cloudfront>/admin` onde um `ADMIN` com MFA gerencia Aplicações, Produtos, Clientes OAuth e Administradores da authentication_api, com sessão no servidor.

**Architecture:** Um repositório com dois pacotes npm (workspaces): `server/` é o BFF (Fastify) que guarda a sessão no Postgres, aplica CSRF e repassa uma lista fechada de rotas admin para a auth-api pela rede interna; `web/` é o React (Vite) servido pelo próprio BFF em `/admin`. Uma imagem Docker, um serviço novo no compose do homolog-ec2.

**Tech Stack:** Node 22, TypeScript, Fastify 5, `@fastify/cookie`, `@fastify/static`, `pg`, `jose` (só `decodeJwt`), Vitest; React 19, Vite, react-router-dom 7, @testing-library/react.

**Spec:** `docs/PLANO_PAINEL_ADMIN_UNIFICADO.md` (fase 1 da tabela "Fases").

## Global Constraints

- Prefixo público: `/admin` (páginas) e `/admin/api` (BFF). Upstream da auth: `AUTH_API_URL` (no compose: `http://auth-api:3000`).
- Cookie de sessão: nome `admin_session`, `HttpOnly; Secure; SameSite=Strict; Path=/admin`. Valor = id aleatório de 32 bytes (base64url); no banco só o SHA-256 do id.
- Tokens da auth nunca chegam ao navegador; no banco ficam cifrados com AES-256-GCM, chave `SESSION_KEY` (64 hex).
- Sessão expira após 30 min sem uso e 8 h desde o login.
- CSRF: cabeçalho `X-CSRF-Token` obrigatório em todo método diferente de GET/HEAD em `/admin/api/*`, exceto `POST /admin/api/session/login` e `POST /admin/api/session/mfa`; comparação em tempo constante.
- Acesso ao painel exige access token com `role = "ADMIN"` e `amr` contendo `"mfa"`.
- O BFF repassa `x-forwarded-for` (o da requisição recebida do nginx) e `x-original-user-agent` à auth, para os limites por IP valerem por administrador.
- `If-Match` é repassado à auth e `ETag` devolvido ao navegador; 412 vira a mensagem "Alguém alterou este registro. Recarregue para ver a versão atual."
- Nenhum token, senha, segredo de cliente ou código MFA em log.
- Imagem `linux/arm64`; textos da interface em português.

## Review Focus

1. **Sessão expirada no meio de uma edição** — o navegador recebe 401 `SESSION_EXPIRED`, o formulário não some sem aviso: a tela mostra "Sua sessão expirou" e leva ao login. Teste no Task 6 (`api.ts`) e no Task 3.
2. **Access token vencido (15 min) com sessão válida** — o BFF renova pelo refresh uma única vez e repete a chamada; se a renovação falhar, destrói a sessão. Teste no Task 4.
3. **Administrador rebaixando a si mesmo ou o último ADMIN** — bloqueado com 409 `LAST_ADMIN`/`SELF_DEMOTION`, mesmo que a API da auth aceitasse. Teste no Task 5.
4. **Usuário comum ou admin sem MFA tentando entrar** — comum: 403 `NOT_ADMIN` e nenhuma sessão criada; admin sem MFA: sessão restrita que só permite ativar o MFA. Teste no Task 3.
5. **Segredo de cliente OAuth** — aparece só na resposta de criação, nunca é gravado pelo BFF nem volta numa listagem; ao fechar o aviso, some da tela. Teste no Task 5 (BFF não loga corpo) e no Task 8.

---

## File Structure

```
package.json                     workspaces: server, web; scripts test/build
tsconfig.base.json
Dockerfile                       build web + server, runtime node:22-alpine
.dockerignore
server/
  package.json, tsconfig.json, vitest.config.ts
  migrations/001_sessions.sql    tabela admin_sessions
  src/config.ts                  leitura e validação das variáveis
  src/crypto.ts                  sealToken/openToken (AES-256-GCM), hashSessionId, newSessionId, safeEqual
  src/session/store.ts           interface SessionStore + tipo Session
  src/session/memory-store.ts    implementação para testes
  src/session/pg-store.ts        implementação Postgres + runMigrations
  src/auth-client.ts             chamadas à auth-api (login, mfaVerify, refresh, logout, mfa setup)
  src/claims.ts                  readClaims(accessToken) -> { sub, role, amr, exp }
  src/routes/session.ts          /admin/api/session/*
  src/routes/proxy.ts            /admin/api/auth/* (lista fechada) + regras de administradores
  src/app.ts                     buildApp(deps) — monta plugins, CSRF, rotas, estático
  src/main.ts                    lê config, cria PgSessionStore, sobe na porta 3200
  test/                          um arquivo por src/ + fake-auth.ts (auth-api falsa em Fastify)
web/
  package.json, tsconfig.json, vite.config.ts (base: '/admin/')
  index.html
  src/main.tsx, src/App.tsx      rotas
  src/api.ts                     fetch com CSRF, erros tipados
  src/session.tsx                contexto de sessão
  src/pages/LoginPage.tsx, MfaPage.tsx, MfaEnrollPage.tsx
  src/layout/Shell.tsx           menu lateral (seções do desenho)
  src/pages/applications/*.tsx, products/*.tsx, client-apps/*.tsx, admins/AdminsPage.tsx
  src/components/ConflictNotice.tsx, HistoryList.tsx
```

Infra (no repositório `authentication_api`, branch `infra/homolog-ec2`): `infra-terraform-proposta/ec2/{main.tf,config.tf,files/deploy.sh,files/nginx.conf.template}` e `scripts/homolog-ec2.sh`.

---

### Task 1: Esqueleto do repositório e núcleo do servidor (config + crypto)

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `.gitignore`, `server/package.json`, `server/tsconfig.json`, `server/vitest.config.ts`, `server/src/config.ts`, `server/src/crypto.ts`
- Test: `server/test/config.test.ts`, `server/test/crypto.test.ts`

**Interfaces:**
- Produces:
  - `loadConfig(env: NodeJS.ProcessEnv): Config` com `Config = { port: number; authApiUrl: string; databaseUrl: string; sessionKey: Buffer; idleMinutes: number; absoluteHours: number; staticDir: string }` (defaults: port 3200, idle 30, absolute 8, staticDir `./public`).
  - `newSessionId(): string` (32 bytes base64url), `hashSessionId(id: string): string` (sha256 hex), `sealToken(key: Buffer, plain: string): string` (`iv.tag.cipher` em base64url), `openToken(key: Buffer, sealed: string): string`, `safeEqual(a: string, b: string): boolean`.

- [ ] **Step 1: Testes que falham**
  - `config.test.ts`: `rejects SESSION_KEY that is not 64 hex chars` (lança erro com "SESSION_KEY"); `rejects AUTH_API_URL that is not http(s)`; `applies defaults` (port 3200, idleMinutes 30, absoluteHours 8). A mensagem de erro não contém o valor da chave.
  - `crypto.test.ts`: `seal then open returns the plain text`; `open with another key throws`; `two seals of the same text differ` (IV aleatório); `hashSessionId is deterministic and 64 hex`; `safeEqual false for different lengths`.
- [ ] **Step 2:** `npm test -w server` → FAIL (módulos inexistentes).
- [ ] **Step 3:** Implementar com `node:crypto` (`aes-256-gcm`, IV de 12 bytes, `timingSafeEqual`).
- [ ] **Step 4:** `npm test -w server` → PASS.
- [ ] **Step 5:** Copiar `docs/` já existentes, `git add -A && git commit -m "chore: scaffold admin panel with server config and crypto"`.

### Task 2: Armazenamento de sessão

**Files:**
- Create: `server/migrations/001_sessions.sql`, `server/src/session/store.ts`, `server/src/session/memory-store.ts`, `server/src/session/pg-store.ts`
- Test: `server/test/session-store.test.ts` (roda a mesma suíte nas duas implementações; a Postgres só com `TEST_DATABASE_URL` definida, senão `describe.skip`)

**Interfaces:**
- Consumes: `hashSessionId`, `sealToken`, `openToken` (Task 1).
- Produces:
  ```ts
  type SessionState = 'active' | 'mfa_enrollment';
  interface Session { id: string; userId: string; email: string; state: SessionState;
    accessToken: string; refreshToken: string; csrfToken: string; createdAt: Date; lastSeenAt: Date }
  interface SessionStore {
    create(s: Omit<Session,'id'|'createdAt'|'lastSeenAt'>): Promise<{ id: string; session: Session }>;
    get(id: string, now: Date): Promise<Session | null>;          // null se não existe ou expirou (e apaga)
    touch(id: string, now: Date): Promise<void>;
    updateTokens(id: string, accessToken: string, refreshToken: string): Promise<void>;
    destroy(id: string): Promise<void>;
  }
  class PgSessionStore implements SessionStore { constructor(pool: Pool, key: Buffer, idleMinutes: number, absoluteHours: number) }
  function runMigrations(pool: Pool): Promise<void>  // aplica migrations/*.sql com IF NOT EXISTS
  ```
  Tabela `admin_sessions(id_hash text primary key, user_id text, email text, state text, access_sealed text, refresh_sealed text, csrf_token text, created_at timestamptz, last_seen_at timestamptz)`.

- [ ] **Step 1: Testes que falham** — `create then get returns tokens in plain text`; `get after 31 min idle returns null`; `get after 8h01 total returns null even if touched`; `touch extends idle window`; `destroy removes`; `store keeps only the hash` (Pg: `select id_hash` ≠ id; memória: chave interna é o hash).
- [ ] **Step 2:** rodar → FAIL.
- [ ] **Step 3:** Implementar as duas; `create` gera o id com `newSessionId()`.
- [ ] **Step 4:** `npm test -w server` → PASS (e com `TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres` num `docker run postgres:16-alpine`, a suíte Pg também passa).
- [ ] **Step 5:** Commit `feat(server): session store with sealed tokens and expiry`.

### Task 3: Login, MFA e sessão (BFF)

**Files:**
- Create: `server/src/claims.ts`, `server/src/auth-client.ts`, `server/src/routes/session.ts`, `server/src/app.ts`, `server/test/fake-auth.ts`
- Test: `server/test/session-routes.test.ts`

**Interfaces:**
- Consumes: `SessionStore`, `Config`.
- Produces:
  - `readClaims(token: string): { sub: string; email?: string; role: string; amr: string[]; exp: number }` (via `decodeJwt`).
  - `AuthClient` com `login(email, password, ctx)`, `mfaVerify(mfaToken, code, method, ctx)`, `refresh(refreshToken, ctx)`, `logout(accessToken)`, `mfaSetup(accessToken)`, `mfaVerifySetup(accessToken, code)`, `request(method, path, { accessToken, body?, query?, ifMatch?, ctx })`; `ctx = { forwardedFor?: string; userAgent?: string }`. Retorna `{ status, headers, body }` sem lançar em 4xx.
  - `buildApp(deps: { config: Config; store: SessionStore; auth: AuthClient; now?: () => Date }): FastifyInstance`.
  - Rotas (respostas JSON):
    - `POST /admin/api/session/login {email,password}` → `200 {state:'mfa_required', methods}` (guarda `mfaToken` num cookie `admin_mfa` HttpOnly de 5 min, cifrado com `sealToken`) | `200 {state:'mfa_enrollment', csrfToken}` (login sem MFA de um ADMIN: cria sessão restrita) | `403 {code:'NOT_ADMIN'}` | `401 {code:'INVALID_CREDENTIALS'}` (repassa 401/423/429 da auth com o mesmo status).
    - `POST /admin/api/session/mfa {code, method}` → `200 {state:'active', email, csrfToken}` + cookie `admin_session`; `403 NOT_ADMIN` se o token final não tiver role ADMIN ou `amr` sem `mfa`.
    - `GET /admin/api/session` → `200 {state, email, csrfToken}` | `401 {code:'SESSION_EXPIRED'}`.
    - `POST /admin/api/session/mfa-setup` (só em `mfa_enrollment`) → `{qrCodeUrl}`; `POST /admin/api/session/mfa-setup/verify {code}` → `{recoveryCodes}` e destrói a sessão (a auth revoga as sessões; o admin entra de novo com MFA).
    - `DELETE /admin/api/session` → chama `logout`, destrói, limpa o cookie; `204`.
  - `fake-auth.ts`: `startFakeAuth(opts): Promise<{ url: string; calls: Call[]; close(): Promise<void> }>` emitindo JWTs não assinados (`alg: none` com `jose.UnsecuredJWT`) com `role`/`amr` configuráveis.

- [ ] **Step 1: Testes que falham** (`app.inject` + `fake-auth` + `MemorySessionStore`):
  - `login of USER returns 403 NOT_ADMIN and sets no session cookie`
  - `login of ADMIN with MFA returns mfa_required and no session`
  - `mfa verify sets admin_session cookie with HttpOnly Secure SameSite=Strict Path=/admin`
  - `mfa verify with token lacking amr mfa returns 403`
  - `ADMIN without MFA gets mfa_enrollment and can only call mfa-setup` (qualquer `/admin/api/auth/*` → 403 `MFA_REQUIRED`)
  - `GET session after 31 min idle returns 401 SESSION_EXPIRED`
  - `forwards x-forwarded-for and x-original-user-agent to auth login`
  - `DELETE session calls auth logout and clears cookie`
  - `mutation without X-CSRF-Token returns 403 CSRF` (em `DELETE /admin/api/session`)
- [ ] **Step 2:** rodar → FAIL.
- [ ] **Step 3:** Implementar; hook `onRequest` em `/admin/api/*` carrega a sessão pelo cookie, faz `touch`, aplica CSRF; logger do Fastify com `redact` para `req.headers.cookie`, `req.headers.authorization` e corpos.
- [ ] **Step 4:** `npm test -w server` → PASS.
- [ ] **Step 5:** Commit `feat(server): admin login with MFA, server-side session and CSRF`.

### Task 4: Proxy para as APIs admin da auth, com renovação de token

**Files:**
- Create: `server/src/routes/proxy.ts`
- Modify: `server/src/app.ts` (registrar)
- Test: `server/test/proxy.test.ts`

**Interfaces:**
- Consumes: `AuthClient.request`, `AuthClient.refresh`, `SessionStore.updateTokens/destroy`.
- Produces: `/admin/api/auth/<rota>` → `/authentication_api/api/v1/<rota>` **somente** para esta lista (qualquer outra → 404 `NOT_ALLOWED`):

  | Método | Rota no BFF |
  | --- | --- |
  | GET, POST | `/admin/applications` |
  | GET, PATCH | `/admin/applications/:applicationId` |
  | GET | `/admin/applications/:applicationId/history` |
  | POST | `/admin/applications/:applicationId/email-preview` |
  | GET, POST | `/admin/products` |
  | GET, PATCH | `/admin/products/:productId` |
  | GET | `/admin/products/:productId/history` |
  | GET, POST | `/client-apps` |
  | GET, PATCH | `/client-apps/:id` |
  | GET | `/client-apps/:id/history` |
  | GET | `/users` (query `role`, `search`, `page`, `limit`) |
  | PATCH | `/users/:id` (corpo aceito: só `{ role }`; outros campos → 400 `ROLE_ONLY`) |

  Repassa query, corpo JSON, `If-Match`; devolve status, corpo e `ETag`.

- [ ] **Step 1: Testes que falham**
  - `allowed route is forwarded with Bearer access token and If-Match`
  - `ETag from auth is returned to the browser`
  - `route outside the list returns 404 NOT_ALLOWED and auth is not called` (ex.: `DELETE /admin/api/auth/users/1`, `GET /admin/api/auth/organizations`)
  - `401 from auth triggers one refresh and a retry with the new token; tokens are updated in the store`
  - `failed refresh destroys the session and returns 401 SESSION_EXPIRED`
  - `412 from auth is passed through with code PRECONDITION_FAILED`
- [ ] **Step 2:** rodar → FAIL.
- [ ] **Step 3:** Implementar com uma tabela de rotas (`{ method, pattern: RegExp }`).
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(server): allowlisted proxy to auth admin APIs with token refresh`.

### Task 5: Regras de administradores e segredo de cliente

**Files:**
- Modify: `server/src/routes/proxy.ts`
- Test: `server/test/admin-rules.test.ts`

**Interfaces:**
- Consumes: proxy do Task 4; `Session.userId`.
- Produces: antes de repassar `PATCH /users/:id` com `role: 'USER'`: se `:id === session.userId` → `409 {code:'SELF_DEMOTION'}`; se `GET /users?role=ADMIN&limit=2` na auth retornar `total <= 1` → `409 {code:'LAST_ADMIN'}`.

- [ ] **Step 1: Testes que falham**
  - `demoting yourself returns 409 SELF_DEMOTION and auth PATCH is not called`
  - `demoting the last admin returns 409 LAST_ADMIN`
  - `demoting another admin when there are two is forwarded`
  - `promoting to ADMIN is forwarded without checks`
  - `client secret in POST /client-apps response is returned once and never appears in logs` (captura o logger com um stream em memória e verifica que o segredo não está nele)
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(server): guard admin demotion and keep client secrets out of logs`.

### Task 6: Web — base, login, MFA e menu

**Files:**
- Create: `web/package.json`, `web/tsconfig.json`, `web/vite.config.ts`, `web/index.html`, `web/src/main.tsx`, `web/src/App.tsx`, `web/src/api.ts`, `web/src/session.tsx`, `web/src/layout/Shell.tsx`, `web/src/pages/LoginPage.tsx`, `web/src/pages/MfaPage.tsx`, `web/src/pages/MfaEnrollPage.tsx`
- Test: `web/src/api.test.ts`, `web/src/pages/LoginFlow.test.tsx`

**Interfaces:**
- Consumes: rotas `/admin/api/session/*` (Task 3).
- Produces:
  - `api<T>(method, path, opts?: { body?, ifMatch? }): Promise<{ data: T; etag?: string }>` — prefixa `/admin/api`, envia `X-CSRF-Token` guardado no contexto, lança `ApiError { status, code }`; em `SESSION_EXPIRED` chama o callback registrado `onSessionExpired`.
  - Rotas do React (base `/admin/`): `/login`, `/login/mfa`, `/mfa/ativar`, `/aplicacoes`, `/aplicacoes/:id`, `/produtos`, `/produtos/:id`, `/clientes-oauth`, `/clientes-oauth/:id`, `/administradores`. Menu do `Shell`: "Organizações" (desabilitado, "em breve"), Autenticação (Aplicações, Produtos, Clientes OAuth, Administradores), Cobrança (desabilitado, "em breve"), Histórico (desabilitado).
- Textos fixos: `"Acesso restrito a administradores."` (NOT_ADMIN), `"Sua sessão expirou. Entre novamente."`, `"E-mail ou senha inválidos."`.

- [ ] **Step 1: Testes que falham**
  - `api sends X-CSRF-Token on POST and not on GET`
  - `api calls onSessionExpired on 401 SESSION_EXPIRED`
  - `login with mfa_required navigates to the code screen`
  - `NOT_ADMIN shows "Acesso restrito a administradores."`
  - `mfa_enrollment shows the QR code and, after verify, lists the 10 recovery codes once`
- [ ] **Step 2:** `npm test -w web` → FAIL. **Step 3:** implementar. **Step 4:** PASS; `npm run build -w web` gera `web/dist`.
- [ ] **Step 5:** Commit `feat(web): admin login, MFA and layout`.

### Task 7: Web — Aplicações e Produtos

**Files:**
- Create: `web/src/components/ConflictNotice.tsx`, `web/src/components/HistoryList.tsx`, `web/src/pages/applications/ApplicationsPage.tsx`, `ApplicationForm.tsx`, `web/src/pages/products/ProductsPage.tsx`, `ProductForm.tsx`
- Test: `web/src/pages/applications/Applications.test.tsx`, `web/src/pages/products/Products.test.tsx`

**Interfaces:**
- Consumes: `api` (Task 6); rotas do Task 4. Campos: aplicação `applicationId, appUrl, productName, fromAddress, logoUrl?, products[], clientAppId?`; produto `productId, audience, name, termsVersion?`.

- [ ] **Step 1: Testes que falham**
  - `editing an application sends If-Match with the ETag from GET`
  - `412 shows "Alguém alterou este registro. Recarregue para ver a versão atual."`
  - `email preview renders subject and link for kind verify`
  - `history lists author, date and changed fields`
  - `product create rejects empty audience before calling the API`
- [ ] **Step 2:** FAIL. **Step 3:** implementar (validação de formulário com as mesmas regras de tamanho dos schemas). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(web): applications and products screens`.

### Task 8: Web — Clientes OAuth e Administradores

**Files:**
- Create: `web/src/pages/client-apps/ClientAppsPage.tsx`, `ClientAppForm.tsx`, `SecretOnceDialog.tsx`, `web/src/pages/admins/AdminsPage.tsx`
- Test: `web/src/pages/client-apps/ClientApps.test.tsx`, `web/src/pages/admins/Admins.test.tsx`

**Interfaces:**
- Consumes: `api`; `POST /client-apps` (campos `name, redirectUrls[], grantTypes?, scopes?, tokenEndpointAuth?, serviceAudience?`); `GET /users?role=ADMIN`, `GET /users?search=`, `PATCH /users/:id {role}`.
- Texto fixo do diálogo: `"Copie o segredo agora. Ele não será exibido novamente."`

- [ ] **Step 1: Testes que falham**
  - `creating a confidential client shows the secret once; after closing the dialog it is not in the DOM`
  - `client_credentials client requires serviceAudience`
  - `admins page lists ADMIN users and promotes a user found by e-mail`
  - `SELF_DEMOTION and LAST_ADMIN show their messages` ("Você não pode remover seu próprio acesso." / "É preciso manter ao menos um administrador.")
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(web): OAuth clients and administrators screens`.

### Task 9: Imagem, servidor de produção e estáticos

**Files:**
- Create: `server/src/main.ts`, `Dockerfile`, `.dockerignore`, `README.md`
- Modify: `server/src/app.ts` (servir `staticDir` em `/admin/`, fallback do SPA para `index.html`; `GET /admin/health` → 200)
- Test: `server/test/static.test.ts`

**Interfaces:**
- Produces: imagem que escuta na porta 3200; variáveis `AUTH_API_URL`, `DATABASE_URL`, `SESSION_KEY`; `main.ts` roda `runMigrations` antes de escutar.

- [ ] **Step 1: Testes que falham** — `GET /admin/ serves index.html`; `GET /admin/aplicacoes falls back to index.html`; `GET /admin/health returns 200 without session`; `GET /admin/api/unknown returns 404 JSON, not index.html`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar; `Dockerfile` multi-stage (`npm ci`, build web e server, runtime `node:22-alpine` com `USER node`, `HEALTHCHECK wget http://localhost:3200/admin/health`).
- [ ] **Step 4:** PASS; `docker buildx build --platform linux/arm64 -t admin-panel:test .` conclui.
- [ ] **Step 5:** Commit `feat: production server and arm64 image`; README com execução local (Postgres em docker, `AUTH_API_URL` apontando para a auth de homologação não funciona por CORS/cookie — usar `fake-auth` ou o ambiente).

### Task 10: Infraestrutura homolog-ec2 e implantação

**Files (repositório `authentication_api`, branch `infra/homolog-ec2`):**
- Modify: `infra-terraform-proposta/ec2/main.tf` (ECR `plataforma/admin-panel` no módulo `ecr`; ARN na política de pull), `ec2/config.tf` (variável `admin_panel_image_tag`; serviço `admin-panel` no compose: imagem, `networks: [app]`, `env_file: secrets/admin-panel.env`, `environment: { AUTH_API_URL = "http://auth-api:3000", PORT = "3200" }`, `depends_on: postgres healthy`, `mem_limit: 192m`, logging em grupo novo `/plataforma-homolog-ec2/admin-panel`), `ec2/variables.tf`, `ec2/files/nginx.conf.template` (`location /admin/ { proxy_pass $admin_upstream; }` com `set $admin_upstream http://admin-panel:3200;`), `ec2/files/deploy.sh` (passo "banco do painel": cria role `admin_app` e banco `admin_panel` se não existirem — o `pg-init.sh` só roda com o volume vazio —, e grava `secrets/admin-panel.env` com `DATABASE_URL=...sslmode=require` e `SESSION_KEY`), `scripts/homolog-ec2.sh` (`secrets` cria `admin-db-password` e `admin-session-key`), `envs/homolog-ec2.tfvars` (`admin_panel_image_tag`), `README.md` (seção homolog-ec2: painel).

- [ ] **Step 1:** `terraform validate` e `terraform plan` no `ec2/`: mostram só o repositório ECR, o log group, a política e os objetos S3.
- [ ] **Step 2:** Publicar a imagem: `docker buildx build --platform linux/arm64 -t <ecr>/plataforma/admin-panel:<sha> --push .` no `admin_panel_autentication_api`.
- [ ] **Step 3:** `scripts/homolog-ec2.sh secrets`, `up`, `deploy`; `deploy` termina com `admin-panel ... (healthy)`.
- [ ] **Step 4:** Verificação:
  - `curl -s -o /dev/null -w '%{http_code}' https://d225n77l5dygrj.cloudfront.net/admin/` → `200`
  - `curl ... /admin/api/session` → `401` com `SESSION_EXPIRED`
  - `curl -X POST ... /admin/api/session/login` com usuário comum → `403 NOT_ADMIN`
  - `scripts/homolog-ec2.sh smoke` segue 5/5.
- [ ] **Step 5:** Commits nos dois repositórios (`feat(infra): admin panel service on homolog-ec2`; `docs: deployment notes`) e push.
