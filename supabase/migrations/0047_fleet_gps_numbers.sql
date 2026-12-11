-- fleet_gps_numbers: «nº móvel (GPS) → matrícula» da frota da Azambuja.
--
-- O Plano de Cargas da TFS traz, na coluna MATRICULA, o nº do GPS da viatura
-- (ex.: 6546, 1181), não a matrícula. Esta tabela traduz esse nº para a
-- matrícula, para o preenchimento da folha da Azambuja usar o plano como
-- segunda fonte da matrícula de cada rota (match.ts, «Matrícula do plano»).
--
-- Origem de cada linha (source):
--   importado  — de um Excel carregado em /dashboard/camioes (Plano Mestre:
--                folhas BANCO DE DADOS / CÉREBRO, coluna GPS; ou uma tabela
--                simples nº móvel + matrícula);
--   manual     — escrita à mão no dashboard;
--   aprendido  — o app viu, num dia com plano + folha, a rota do nº X feita
--                pela matrícula Y com paragens GPS nas lojas da rota. Nunca
--                substitui uma linha importada/manual.
--
-- Separada de fleet_trucks (0025) de propósito: lá o nº é o da folha TFS
-- (200, 25, 501…), outra numeração.

create table if not exists fleet_gps_numbers (
  gps_number text primary key,
  plate text not null,
  source text not null default 'manual'
    check (source in ('importado', 'manual', 'aprendido')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists fleet_gps_numbers_plate_idx on fleet_gps_numbers (plate);

-- Same stance as every other table (0021 / 0024 / 0025): only the service-role
-- key talks to it; RLS on with no policies + no anon/authenticated grants.
alter table fleet_gps_numbers enable row level security;
revoke all on fleet_gps_numbers from anon, authenticated, public;
