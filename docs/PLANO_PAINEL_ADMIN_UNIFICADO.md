# Painel administrativo unificado (autenticação + cobrança)

> Desenho aprovado em 2026-12-13. Substitui o escopo da E6.2 (plano do painel de clientes (`authentication_api/doc/PLANO_PAINEL_ADMIN_CLIENTES.md`)), que previa um painel só para a autenticação.
> Repositório novo: `capcodesolucoes/admin_panel_autentication_api`. Cópia de `authentication_api/doc/PLANO_PAINEL_ADMIN_UNIFICADO.md`.

## Intenção

Hoje a plataforma é operada por terminal: SQL para promover administrador e carregar planos, `curl` para as APIs admin da auth, `tfvars` + `deploy` para liberar vendas ou mudar as organizações piloto. O objetivo é que a equipe da CapCode opere a autenticação e a cobrança **num só painel, com um só login**, e que, ao abrir uma organização, veja juntos os dados dela nos dois serviços (quem são os membros, em que produtos entrou, se tem assinatura, se pagou, até quando tem acesso).

Usuários: só a equipe interna da CapCode, com papel global `ADMIN`. Clínicas e autônomos nunca acessam o painel.

## Objetivos

- Login de administrador com e-mail, senha e MFA; recusa quem não é `ADMIN`.
- Autenticação: aplicações, produtos, clientes OAuth, administradores.
- Cobrança: planos e cupons, vendas e organizações piloto, assinaturas.
- **Organizações:** buscar qualquer organização e ver, numa página, os dados da auth e da cobrança dela.
- Histórico: quem mudou o quê e quando, nos dois serviços.
- Rodar na infraestrutura existente (homolog-ec2) sem custo adicional.

## Não objetivos

- Alterar assinaturas ou pagamentos (cancelar, estornar, conceder acesso manual). Na cobrança, assinaturas e pagamentos são **só leitura**; essas operações continuam no painel do Asaas.
- Criar ou editar usuários finais, membros ou organizações dos clientes (isso é do onboarding nos produtos).
- Relatórios financeiros, gráficos de receita, exportações.
- Painel para administradores das clínicas.

## Anti-objetivos (falhas mesmo que funcione)

- Tokens de acesso ou refresh no navegador (localStorage, cookie legível por JS).
- O painel ler ou gravar direto nos bancos: tudo passa pelas APIs dos serviços, que validam e auditam.
- Uma alteração administrativa sem registro de autor e campos alterados.
- Quebrar a configuração atual por variáveis de ambiente: a configuração em banco tem precedência, o ambiente segue como fallback (mesmo padrão da E6.1 na auth).
- Um segredo (cliente OAuth) exibido mais de uma vez ou gravado em log.

## Restrições

- Admin exige `role = ADMIN` **e** login com MFA (claim `amr` com `mfa`); `ADMIN_MFA_REQUIRED` não pode ser desligado em produção.
- A cobrança valida tokens da auth por JWKS e já usa o mesmo `organizationId` (cuid da auth) em assinaturas, pagamentos e tentativas de checkout: é a chave que une as duas visões.
- Conta AWS no plano FREE: nenhum recurso pago novo. O painel roda como mais um container na EC2 da homologação.
- Sem domínio próprio: o painel fica em `https://<cloudfront>/admin`, na mesma distribuição.
- Stack existente: APIs em Node 22 + Fastify 5 + TypeScript + Prisma + Vitest; frontend atual em React + Vite.

## Abordagens consideradas

| | Abordagem | Troca | Decisão |
| --- | --- | --- | --- |
| A | **Um painel novo (React) + BFF próprio, em repositório da organização** | Mais uma peça para manter (o BFF), mas sessão segura, um login para os dois serviços e a página da organização montada num lugar só | **Escolhida** |
| B | Evoluir o `authentication_frontend` | Reaproveita pouco (3 telas); o repositório é pessoal (`alexbastos`) e não tem BFF, o que obrigaria tokens no navegador | Descartada |
| C | Dois painéis (o da E6.2 para a auth e outro para a cobrança) | Dois logins, duas sessões, e a visão por organização teria de ser feita duas vezes | Descartada pelo pedido |

## Desenho

### Arquitetura

```
Navegador ──HTTPS──▶ CloudFront ──▶ nginx (EC2) ──/admin/*──▶ admin-panel (container)
                                                               ├─ serve o build do React
                                                               └─ /admin/api/* = BFF ──▶ auth-api (rede interna)
                                                                                     └──▶ billing-api (rede interna)
```

- **BFF** (Node 22 + Fastify, no mesmo container do build estático): guarda a sessão no servidor e chama as APIs pela rede interna do compose, com o access token do administrador. O navegador só recebe um cookie de sessão `HttpOnly; Secure; SameSite=Strict; Path=/admin`.
- **Sessão** (decisão do Claude): tabela de sessões num banco próprio `admin_panel` no mesmo Postgres, com usuário próprio (mesmo padrão de isolamento de `auth_app`/`billing_app`). Guarda access e refresh token cifrados; renova pelo `/auth/refresh`; expira por inatividade (30 min) e por tempo total (8 h).
- **CSRF**: token sincronizado por sessão, enviado em cabeçalho em toda mutação; o BFF recusa mutação sem ele.
- **Concorrência**: o painel repassa `ETag`/`If-Match`; em conflito (412), mostra "alguém alterou isto" com opção de recarregar.

### Login

1. E-mail e senha → BFF chama `POST /auth/login`.
2. `mfa_required` → tela do código (TOTP, e-mail ou recuperação) → `POST /auth/mfa/verify`.
3. O BFF confere no token `role = ADMIN` e `amr` com `mfa`; senão, encerra e mostra "acesso restrito a administradores".
4. Administrador sem MFA ativo: o painel orienta a ativar (QR code) antes de liberar o acesso.

### Telas

```
┌ Painel CapCode ─────────────────────── capcode@… · Sair ┐
│ ORGANIZAÇÕES        │                                    │
│ AUTENTICAÇÃO        │                                    │
│  Aplicações         │                                    │
│  Produtos           │                                    │
│  Clientes OAuth     │                                    │
│  Administradores    │                                    │
│ COBRANÇA            │                                    │
│  Planos e cupons    │                                    │
│  Vendas e piloto    │                                    │
│ HISTÓRICO           │                                    │
└─────────────────────┴────────────────────────────────────┘
```

**Organizações** (tela inicial): busca por nome ou slug; lista com nome, tipo (clínica/individual), produtos, situação da assinatura.

```
Clínica Exemplo (clinica-exemplo) · id cm4x9k2…            [Incluir no piloto]
─ Autenticação ─────────────────────  ─ Cobrança ──────────────────────────────
Tipo: clínica · criada 13/12/2026      OrthoVetIA: ATIVA até 13/01/2027
Membros (3): Ana (OWNER), …            Plano: Mensal · R$ 69,90 · próxima cobrança 13/01
Produtos: OrthoVetIA (termos 2026-12)  Pagamentos: 13/12 R$ 69,90 Pix CONFIRMADO
Onboarding: concluído                  Tentativas de checkout: 1 concluída
                                       Piloto: sim · Acesso comercial: liberado
```

- **Aplicações / Produtos / Clientes OAuth**: listar, criar, editar, histórico; prévia do e-mail da aplicação; segredo do cliente confidencial exibido uma vez, com aviso.
- **Administradores**: lista de `ADMIN`, promover/rebaixar por e-mail (usa `PATCH /users/:id`, que já existe). Não permite rebaixar a si mesmo nem o último administrador.
- **Planos e cupons**: por produto; criar plano, ativar/desativar; criar cupom (percentual/valor, planos válidos). **Preço de plano com assinaturas não muda** (decisão do Claude, para não alterar cobranças em curso): para mudar o preço, cria-se um plano novo e desativa-se o antigo.
- **Vendas e piloto**: por produto, liga/desliga vendas (`CHECKOUT_ENABLED`), escopo (`pilot`/`all`) e organizações piloto escolhidas pela busca de organizações (sem digitar ids). Mostra de onde vem o valor efetivo (banco ou ambiente).
- **Histórico**: linha do tempo unificada (auth + cobrança), filtrável por serviço, alvo e autor.

### Trabalho nos serviços

**authentication_api** (o que existe é reaproveitado sem mudança):
- Novo: `GET /admin/organizations` (busca, paginação) e `GET /admin/organizations/:id` (dados, membros, produtos, onboarding), restritos a `ADMIN` com MFA e auditados como leitura administrativa.
- Novo: `GET /admin/audit` (consulta unificada do histórico da auth), se o histórico por recurso não bastar.

**billing_api** (hoje sem nenhuma rota administrativa):
- Autorização admin: aceita tokens da auth com `role = ADMIN` e `amr` com `mfa`.
- Planos e cupons: listar, criar, ativar/desativar (com a regra de preço acima).
- Configuração de vendas **em banco por produto** (`checkoutEnabled`, `salesScope`, `pilotOrganizationIds`), com precedência sobre `CHECKOUT_ENABLED`/`SALES_SCOPE`/`SALES_PILOT_ORGANIZATION_IDS` e fallback para elas; `ETag`/`If-Match`; aplicada sem reiniciar (cache curto, como `APPLICATION_CONFIG_REFRESH_SECONDS` na auth).
- Leitura por organização: assinatura(s), pagamentos, tentativas de checkout, decisão de acesso comercial.
- Auditoria das alterações administrativas (autor, alvo, campos, data) e consulta do histórico.

### Infraestrutura

- Imagem `plataforma/admin-panel` no ECR (arm64); serviço `admin-panel` no compose do homolog-ec2; rota `/admin/` no nginx; banco `admin_panel` criado pelo `pg-init`/deploy; segredo de cifra das sessões no SSM.
- Sem recurso AWS novo além do repositório ECR.

## Fases

| Fase | Entrega | Pronto quando |
| --- | --- | --- |
| 1 | Repositório, BFF com login + MFA + sessão + CSRF, deploy no homolog-ec2; telas Aplicações, Produtos, Clientes OAuth e Administradores (APIs existentes) | Admin entra com MFA, cadastra um cliente OAuth e vê o segredo uma vez; usuário comum é recusado; sessão some ao sair |
| 2 | Auth: rotas admin de organizações; tela Organizações com a parte da autenticação | Admin busca "orthovetia" e vê membros e produtos |
| 3 | Billing: autorização admin, planos/cupons, configuração de vendas em banco, auditoria; telas Planos e cupons, Vendas e piloto | Admin inclui uma organização no piloto e liga as vendas sem `deploy`; a mudança aparece no histórico |
| 4 | Billing: leitura por organização; parte da cobrança na página da organização; Histórico unificado | A página de uma organização com compra no sandbox mostra assinatura, pagamento e acesso |

## Deixado para quem construir

- Bibliotecas de UI, roteamento e formulários no React.
- Formato das respostas novas, nomes de rotas e de tabelas (seguindo o estilo de cada API).
- Como o BFF cifra os tokens na sessão (chave no SSM).
- A audiência aceita pelas rotas admin da cobrança (o token do admin sai com a audiência padrão da auth); definir junto com a fase 3, sem aceitar tokens sem `role = ADMIN` e `amr` com `mfa`.
- Testes: unitários e de contrato nas APIs (Vitest), testes do BFF; ponta a ponta mínimo do login com MFA.
