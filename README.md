# Body Perfect Gym · Sistema de gestión

Sistema web de gestión del gimnasio Body Perfect Gym (Tauramena, Casanare).

- **Frontend:** Vite + React + TypeScript + Tailwind, publicado en GitHub Pages.
- **Backend:** Supabase (PostgreSQL, Auth, RLS, funciones SQL y Edge Functions).

## Desarrollo local

Requisitos: Node LTS y Git.

```bash
npm install
cp .env.example .env.local   # y llena la URL y la llave pública de Supabase
npm run dev
```

En `.env.local` solo va la llave **pública** (`sb_publishable_...` o `anon`). La llave secreta nunca va en este repositorio.

## Base de datos

Todo cambio de esquema va como migración en `supabase/migrations/`.

```bash
npx supabase login
npx supabase link --project-ref <ref-del-proyecto>
npx supabase db push            # aplica las migraciones pendientes
npx supabase functions deploy admin-users
```

## Publicación

Cada push a `main` publica el sitio con GitHub Actions (`.github/workflows/deploy.yml`).
Secretos del repositorio necesarios: `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`.

## Respaldos

Los respaldos tienen datos personales y **nunca** van a este repositorio. Se guardan en el repositorio privado `body-perfect-gym-respaldos`.
