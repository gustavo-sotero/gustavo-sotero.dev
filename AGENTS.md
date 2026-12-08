# AGENTS.md — Portfolio (gustavo-sotero.dev)

> Escopo: raiz do monorepo (`apps/*` + `packages/shared`). Gerado de evidência do repositório em 2026-12-08; atualize quando manifests, configs ou estrutura mudarem.
> Core + roteamento de skills: `CORE.md` — leia primeiro se o seu harness não o carrega automaticamente. Este arquivo é o detalhe; não o repete.
> Budget: ≤24 KB / ≤200 linhas. Um fato por bullet (≤2 linhas). Detalhe mora em `docs/` e é linkado, não copiado.

## 1. Visão geral

Portfólio pessoal full-stack de Gustavo Sotero, usado como prova técnica de engenharia: filas, cache, segurança, CRUD admin, moderação de comentários, uploads diretos, otimização de imagem, analytics e jobs em background.
O site público e o admin são servidos pelo Next (`apps/web/src/app`); o browser chama `/api/*`, que o proxy (Traefik/Dokploy) encaminha sem o prefixo para a API Hono na porta 3000.
Entradas: `apps/api/src/index.ts`, `apps/worker/src/index.ts`, `apps/web/src/app/layout.tsx`.

## 2. Stack & linguagens

- Bun como runtime/gerenciador (`bun.lock`, `package.json` workspaces `apps/*`, `packages/*`); TypeScript strict ES2022 (`tsconfig.base.json`); Biome 2.6.10 (`biome.json`).
- API: Hono 4.13 + Zod 4 (`apps/api/package.json`), Drizzle ORM 0.45 + `postgres`, BullMQ 6 + ioredis, LogTape, OpenRouter/AI SDK.
- Worker: consumidores BullMQ 6, `sharp` 0.35 para imagens, AI SDK/OpenRouter.
- Web: Next 16.3 App Router, React 19.2, Tailwind 4.3, shadcn/radix/base-ui, TanStack Query, Recharts, `@react-pdf/renderer`.
- Shared: contratos Zod, tipos, constantes e schema Drizzle — fonte única para API, worker e web.

## 3. Estrutura do repositório

- `apps/api/src`: `app.ts` monta o Hono; `routes/{public,admin}`; `services/`; `repositories/`; `middleware/`; `lib/` (cache, filas, response); `db/` (migrate, seed, audit, backfill).
- `apps/worker/src`: `index.ts` sobe workers e outbox relay; `jobs/`; `queues.ts`; `lib/worker-registry`.
- `apps/web/src`: `app/(public)` e `app/(admin)`; `components/{admin,blog,home,layout,projects,resume,shared,ui}`; `lib/data/public` com `'use cache'`; `lib/api.server.ts`.
- `packages/shared/src`: `schemas/`, `types/`, `constants/`, `db/schema/`, `lib/` — contratos e nomes de fila compartilhados.
- `drizzle/`: migrations 0000–0009 + meta; `docs/`: 5 docs operacionais; `docker/`: Dockerfiles; `scripts/`: build de serviço e kill-ports.

## 4. Arquitetura & fluxos

- Request API: `app.ts` (bodyLimit → requestId → CORS → secureHeaders → analytics → cacheControl → logger → CSP) → rota → validação Zod → service → repository → Postgres; resposta em envelope JSON.
- Auth admin: `/admin/*` exige cookie `admin_token` (JWT HS256, `sub = ADMIN_GITHUB_ID`) e CSRF `X-CSRF-Token`; detalhe em `docs/auth-admin.md`.
- Escrita: registro de negócio + linha de outbox na mesma transação; relay no worker publica BullMQ; nomes em `packages/shared/src/constants/queues.ts`; detalhe em `docs/outbox-queues-worker.md`.
- Cache: leitura read-through no Redis da API (`apps/api/src/lib/cache.ts`) + `'use cache'`/`cacheTag` no Next; invalidação por `POST /_internal/revalidate`; detalhe em `docs/caching.md`.
- IA: geração de tópico/rascunho assíncrona, runs persistidas e BullMQ, endpoints 202 + polling; detalhe em `docs/ai-generation.md`.
- Web→API: SSR usa `API_INTERNAL_URL` (`http://api:3000`); browser usa `NEXT_PUBLIC_API_URL`; o proxy remove o prefixo `/api`.

## 5. Convenções & padrões

- Contratos e tipos sempre em `packages/shared` via subpaths explícitos (`@portfolio/shared/schemas/*`, `types/*`, `constants/*`, `lib/*`); o barrel raiz é transitório.
- Respostas usam `successResponse`/`paginatedResponse`/`windowedResponse`/`errorResponse` de `apps/api/src/lib/response.ts`; erro = `{code,type,message,details}`.
- Validação com schemas Zod compartilhados e helpers de `lib/validate.ts`; entrada inválida vira 400 `VALIDATION_ERROR`.
- Nomenclatura: arquivos kebab-case, componentes PascalCase, hooks `use*`, tabelas/colunas snake_case no schema Drizzle.
- Erros passam por `globalErrorHandler` + `postgresErrors`; não engolir exceção; logs LogTape com categoria `portfolio:api:http`.
- Imports ordenados pelo Biome; no web o alias `@/*` aponta para `src/*`.
- Commits seguem Conventional Commits (`fix(scope):`, `feat(scope):`, `chore:`), como no histórico.

## 6. Comandos & workflows

Setup local (README):

```bash
bun install
cp .env.example .env
docker compose -f docker-compose.dev.yml up -d
bun run db:migrate
bun run db:seed
```
Desenvolvimento:

```bash
bun run dev        # api :3000, worker e web :3001
bun run dev:api
bun run dev:web
```
Qualidade e build:

```bash
bun run test       # Vitest por workspace; nunca `bun test`
bun run lint
bun run type-check
bun run build
```
Banco:

```bash
bun run db:generate       # sempre da raiz
bun run db:migrate
bun run db:audit:schema
```
Serviços de teste: `bun run test:services`. Teste de um workspace: `bun run --filter @portfolio/api test`.
Não há comando de deploy no repo; a publicação é feita pelo Dokploy (README).

## 7. Configuração & ambiente

- `.env` único na raiz serve todos os apps; `.env.example` documenta todas as variáveis — não duplique por app.
- A API valida o ambiente com Zod em `apps/api/src/config/env.ts` e aborta com erro; em produção `ALLOWED_ORIGIN`, `API_PUBLIC_URL` e `GITHUB_CALLBACK_URL` não podem usar `http://`.
- Web: `NEXT_PUBLIC_*` são build-time (Dockerfile ARG/ENV); runtime usa `API_INTERNAL_URL` e `REVALIDATE_SECRET`; `apps/web/src/lib/env.ts` valida no build.
- Flags `RATE_LIMIT_LOCAL_FALLBACK` e `OAUTH_STATE_LOCAL_FALLBACK` são true em dev/test e devem ficar false em produção multi-instância.
- Segredos: `JWT_SECRET` ≥32, `IP_HASH_SALT`, `REVALIDATE_SECRET`, Turnstile, credenciais S3/Telegram e `OPENROUTER_API_KEY`; nunca commitar `.env`.

## 8. Testes & gates de qualidade

- Vitest por workspace; a raiz roda `api`, `worker`, `web` e `shared`. Web usa jsdom, aliases e `maxWorkers: 1`; API/worker usam ambiente node.
- Nunca use `bun test` diretamente: perde configs, setup e aliases (aviso no `README.md`).
- CI (`.github/workflows/ci.yml`): lint Biome, dependency audit, type-check, test com Postgres+Redis, smoke de schema (migrate + parity), builds de api/worker/web, build Docker e `docker compose config`.
- Não há gate de cobertura nem E2E de browser no repositório.
- Antes de concluir: `bun run test`, `bun run lint`, `bun run type-check`; rode `bun run build` quando rota, env ou build mudarem.

## 9. Git & contribuição

- Branch base `main`; CI roda em push/PR.
- Conventional Commits é o padrão observado no histórico.
- Não há `CONTRIBUTING.md` nem template de PR no repositório.

## 10. Decisões arquiteturais

- Next com `cacheComponents: true` (PPR): rotas de detalhe chamam `await connection()`; listings usam loaders assíncronos em Suspense (`README.md`).
- Nomes de fila centralizados em `shared/constants/queues.ts`; renomear sem migrar o Redis orfana jobs (`docs/outbox-queues-worker.md`).
- BullMQ v6: retenção diária via `queue.upsertJobScheduler`, não `repeat` em `add` (`apps/worker/src/index.ts`).
- Paridade de schema auditada no startup da API e em `/ready`; migration `0007` é idempotente (`README.md`).
- Listas públicas usam `windowedResponse` sem `COUNT` para evitar custo (`docs/caching.md`).
- O outbox garante entrega de eventos mesmo se o publish falhar, com jobId determinístico (`docs/outbox-queues-worker.md`).

## 11. Traps & não faça

- Não rode `bun test`: use `bun run test`; o runner nativo dá falso `document is not defined`.
- Não rode `db:generate` fora da raiz: o config e a saída (`drizzle/`) são resolvidos a partir dela.
- Em banco legado, não rode `db:migrate` antes de `db:backfill:comments`; a migration falha se `comments.rendered_content` for null.
- Não adicione prefixo `/api` nas rotas Hono: o proxy já remove esse prefixo antes de encaminhar.
- Não renomeie `QUEUE_CATALOG` sem plano de drenagem: a chave do Redis muda e jobs ficam órfãos.
- Não copie a CSP relaxada de `/doc*` para outras rotas; a exceção é só para a documentação.
- Não esqueça `await connection()` em detalhes do Next: o build quebra e a produção serve shell vazio.
- Não ignore invalidação de cache em escrita admin: atualize os grupos da API e chame `revalidateTag`.
- `NEXT_PUBLIC_*` entra no bundle em build-time; mudar exige rebuild da imagem web.
- O `.gitignore` ignora `/uploads/` só na raiz; `apps/web/src/app/**/uploads` é versionado de propósito.
- Não trate ausência de skill como falha: skills são locais da máquina (`~/.agents/skills`).

## 12. Gaps (buscado, não encontrado)

- Sem `CONTRIBUTING.md`, `CHANGELOG.md` ou ADRs; decisões vivem no `README.md` e em `docs/`.
- Sem E2E de browser (Playwright/Cypress) e sem testes automatizados de acessibilidade.
- Sem gate de cobertura, husky ou lint-staged.
- Sem `apps/web/src/middleware.ts`; proteção do admin é feita por server components e pela API.
- Sem scripts de deploy versionados; Dokploy é externo.
- Sem `.agents/skills` no repo; catálogo vem de `~/.agents/skills`.
- `next-best-practices` existe como pasta em `~/.agents/skills` sem `SKILL.md`, portanto não é invocável.
- Nenhum skill instalado para deploy/Dokploy ou tuning específico de PostgreSQL.
