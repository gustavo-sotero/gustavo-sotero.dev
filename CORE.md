# CORE.md — Portfolio (gustavo-sotero.dev)

> Core file — wired: always loaded via `opencode.json` (`instructions`). Full detail: `AGENTS.md`. Generated from repo evidence on 2026-12-08; re-run `inithis` when manifests, configs, structure or installed skills change.
> Budget: ≤8 KB / ≤90 lines. One fact per bullet. Every skill listed here was verified on disk and matched to this repo.

## O que é

Portfólio pessoal full-stack de Gustavo Sotero, usado como prova técnica (filas, cache, segurança, CRUD, moderação, uploads, analytics).
Monorepo Bun com API Hono, worker BullMQ e web Next 16; contratos compartilhados em `packages/shared`.

## Stack em uma linha

Bun + TypeScript strict (`bun.lock`, `tsconfig.base.json`) · Hono 4 + Zod 4 (`apps/api`) · Drizzle 0.45 + PostgreSQL (`drizzle/`) · BullMQ 6 + Redis (`apps/worker`) · Next 16.3 App Router + React 19 + Tailwind 4 (`apps/web`) · Biome 2.6 (`biome.json`).

## Comandos que importam

```bash
bun install
docker compose -f docker-compose.dev.yml up -d
bun run db:migrate && bun run db:seed
bun run dev          # api :3000, worker, web :3001
bun run test         # Vitest por workspace — nunca `bun test`
bun run lint && bun run type-check
bun run build
```

## Regras que mordem

- Nunca rode `bun test` direto: use `bun run test` (Vitest por workspace; o runner nativo perde jsdom/setup/aliases).
- Gere migrations só pela raiz: `bun run db:generate` (schema em `packages/shared/src/db/schema`, saída `drizzle/`); em DB legado rode `db:backfill:comments` antes de `db:migrate`.
- `.env` existe só na raiz e serve todos os apps; scripts de DB precisam apenas de `DATABASE_URL` (+`NODE_ENV` opcional).
- Nomes de fila têm fonte única em `packages/shared/src/constants/queues.ts`; renomear sem migrar o Redis orfana jobs.
- Rotas de detalhe do Next (`/blog/[slug]`, `/projects/[slug]`) exigem `await connection()` antes de `params` (`cacheComponents: true`), senão o build falha e a produção serve shell vazio.

## Skills deste projeto

Instaladas em `~/.agents/skills`; invoque pelo id exato com o mecanismo de skills do harness. Ausência de um id não é erro.

| Skill                          | Invocar quando                           | Por que neste repo                                                |
| ------------------------------ | ---------------------------------------- | ----------------------------------------------------------------- |
| graphify                       | qualquer tarefa neste repo               | propósito universal: grafo de conhecimento do projeto e consultas |
| deep-research                  | onboarding ou entender fluxo/arquitetura | propósito universal: investigação interna com evidência           |
| root-cause-investigation       | bug, teste ou build falhando             | propósito universal: causa raiz antes de corrigir                 |
| verification-before-completion | antes de declarar concluído              | propósito universal: rodar as checagens e provar                  |
| implementation-review          | revisar diff/spec na sessão              | propósito universal: validar mudanças contra o projeto            |
| drizzle-orm-patterns           | schema, query, transação ou migration    | Drizzle 0.45 + drizzle-kit em `packages/shared` e `drizzle/`      |
| sql-optimization-patterns      | query lenta ou índice                    | Postgres + Drizzle; migration 0009 adiciona índice em comments    |
| vercel-react-best-practices    | página/componente/dados no Next          | Next 16.3 App Router, React 19, RSC e `use cache`                 |
| ui-ux-pro-max                  | criar/ajustar UI do site ou admin        | Tailwind 4 + shadcn/radix/base-ui em `apps/web/src/components`    |
| impeccable                     | revisar/polir interface e acessibilidade | site público e admin com Tailwind, estados e formulários          |
| web-perf                       | Core Web Vitals/Lighthouse               | site público Next com imagens S3, OG e PDF                        |
| test-driven-development        | nova feature ou correção                 | suítes Vitest em api, worker, web e shared                        |
| git-commit-merge               | landar trabalho                          | histórico usa Conventional Commits; CI em push/PR                 |

## Playbooks

### Nova feature de API

1. **Plain action (no skill)** — definir/estender contrato em `packages/shared/src/schemas` e tipos.
2. **test-driven-development** — escrever o teste Vitest que falha antes da rota.
3. **drizzle-orm-patterns** — só se houver schema/query/migration novo.
4. **Plain action (no skill)** — implementar rota → service → repository com envelope e validação Zod.
5. **verification-before-completion** — `bun run test`, `lint`, `type-check` e `build` se a rota mudou.

### Alteração de UI/página

1. **Plain action (no skill)** — localizar grupo `(public)`/`(admin)` e o loader em `apps/web/src/lib/data`.
2. **vercel-react-best-practices** — dados em Server Components/`use cache`, sem waterfall.
3. **ui-ux-pro-max** — padrão visual, estados e responsividade.
4. **impeccable** — revisão de hierarquia, acessibilidade e movimento.
5. **verification-before-completion** — teste do web, type-check e build.

### Bug em produção

1. **root-cause-investigation** — reproduzir e evidenciar a causa, sem corrigir ainda.
2. **test-driven-development** — teste de regressão que falha.
3. **Plain action (no skill)** — aplicar a correção mínima e revisar efeitos em cache/fila.
4. **verification-before-completion** — suíte completa + build.

### Schema ou migration

1. **drizzle-orm-patterns** — modelar schema/relações em `packages/shared`.
2. **Plain action (no skill)** — `bun run db:generate` na raiz e revisar o SQL gerado.
3. **sql-optimization-patterns** — índices e plano de query.
4. **Plain action (no skill)** — `bun run db:migrate` e `bun run db:audit:schema`.
5. **verification-before-completion** — testes de API + smoke de schema.

### Landar e publicar

1. **implementation-review** — revisar o diff e riscos antes do commit.
2. **verification-before-completion** — confirmar lint, type-check, test e build verdes.
3. **git-commit-merge** — commit convencional e merge/push para `main`.

## Leia a seguir

- `AGENTS.md` — referência completa (estrutura, fluxos, comandos, traps).
- `README.md` e `docs/` — topologia, cache, outbox/filas, auth e IA.
