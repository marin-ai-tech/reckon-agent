// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.174.0 (field, project A run 1 — R1): run 1 wrote `packages/server/migrations/0011_review_assistant_digest.sql`
// (a table rebuilt without its `quality` column) and edited `publish.ts` and `paths.ts` outside the brief's start
// list; every check passed them, and the lead's diff review was the only instrument that saw them. The scanner's
// findings and the listing, pinned on the field's own files.
import test from "node:test";
import assert from "node:assert/strict";

import {
  isMigrationPath,
  destructiveMigrations,
  briefNamesMigration,
  describeDestructiveMigration,
  outOfBriefEdits,
  describeOutOfBriefEdits,
  briefNamedPaths,
  createdTestFiles,
  headlineStatements
} from "../scripts/lib/diff-findings.mjs";

const FIELD_MIGRATION = "packages/server/migrations/0011_review_assistant_digest.sql";
const FIELD_SQL =
  "CREATE TABLE artifact_versions_new AS SELECT id, version FROM artifact_versions;\n" +
  "DROP TABLE artifact_versions;\n" +
  "ALTER TABLE artifact_versions_new RENAME TO artifact_versions;\n";

test("isMigrationPath: the frameworks' migration directories, Flyway, any .sql; source is not", () => {
  for (const p of [FIELD_MIGRATION, "migrations/001_init.sql", "src/migrate/20260923_x.js", "alembic/versions/0011_x.py", "prisma/migrations/2026_x/migration.sql", "db/migrate/20260923_drop_quality.rb", "sql/V3__drop_legacy.sql", "schema/cleanup.sql"]) {
    assert.equal(isMigrationPath(p), true, p);
  }
  for (const p of ["packages/server/src/publish.ts", "src/models/artifact.py", "README.md", "tests/migrations.test.mjs"]) {
    assert.equal(isMigrationPath(p), false, p);
  }
});

test("destructiveMigrations: the field's 0011 file — a created migration that rebuilds a table and drops the old one", () => {
  const found = destructiveMigrations([{ file: FIELD_MIGRATION, before: null, after: FIELD_SQL, created: true }]);
  assert.deepEqual(found, [
    { file: FIELD_MIGRATION, statements: ["CREATE TABLE artifact_versions_new AS SELECT", "DROP TABLE artifact_versions"], wholeFile: false }
  ]);
  // The line leads with the statement that names the loss — the DROP — whatever the file's order.
  assert.equal(describeDestructiveMigration(found[0]), `⚠️ destructive migration: ${FIELD_MIGRATION} — DROP TABLE artifact_versions; CREATE TABLE artifact_versions_new AS SELECT`);
  assert.equal(describeDestructiveMigration(found[0], { namedByBrief: true }), `⚠️ destructive migration: ${FIELD_MIGRATION} — DROP TABLE artifact_versions; CREATE TABLE artifact_versions_new AS SELECT (named by the brief)`);
  assert.deepEqual(headlineStatements(found[0]), ["DROP TABLE artifact_versions", "CREATE TABLE artifact_versions_new AS SELECT"]);
  assert.deepEqual(headlineStatements({ statements: ["TRUNCATE TABLE a"] }), ["TRUNCATE TABLE a"]);
  assert.deepEqual(headlineStatements(null), []);
});

test("destructiveMigrations: every SQL form — DROP COLUMN, TRUNCATE, IF EXISTS — and the ORM forms", () => {
  const sql = destructiveMigrations([{ file: "migrations/0012_x.sql", before: null, created: true, after: "ALTER TABLE artifact_versions DROP COLUMN quality;\nTRUNCATE TABLE audit_log;\nDROP TABLE IF EXISTS legacy;\nCREATE INDEX idx ON t(a);\n" }]);
  assert.deepEqual(sql[0].statements, ["ALTER TABLE artifact_versions DROP COLUMN quality", "TRUNCATE TABLE audit_log", "DROP TABLE IF EXISTS legacy"]);
  const rails = destructiveMigrations([{ file: "db/migrate/20260923_drop_quality.rb", before: null, created: true, after: "class DropQuality < ActiveRecord::Migration[7.1]\n  def change\n    remove_column :artifact_versions, :quality, :integer\n  end\nend\n" }]);
  assert.deepEqual(rails[0].statements, ["remove_column :artifact_versions, :quality, :integer"]);
  const alembic = destructiveMigrations([{ file: "alembic/versions/0011_x.py", before: null, created: true, after: 'def upgrade():\n    op.drop_column("artifact_versions", "quality")\n    op.drop_table("legacy")\n' }]);
  assert.deepEqual(alembic[0].statements, ['op.drop_column("artifact_versions", "quality")', 'op.drop_table("legacy")']);
  const knex = destructiveMigrations([{ file: "migrations/20260923_x.js", before: null, created: true, after: "exports.up = (knex) => knex.schema.alterTable('artifact_versions', (t) => { t.dropColumn('quality'); });\n" }]);
  assert.deepEqual(knex[0].statements, [".dropColumn('quality')"]);
  const django = destructiveMigrations([{ file: "app/migrations/0011_x.py", before: null, created: true, after: "operations = [migrations.RemoveField(model_name='artifactversion', name='quality'), migrations.DeleteModel(name='Legacy')]\n" }]);
  assert.deepEqual(django[0].statements, ["migrations.RemoveField(", "migrations.DeleteModel("]);
  const sequelize = destructiveMigrations([{ file: "migrations/20260923-x.js", before: null, created: true, after: "await queryInterface.removeColumn('artifact_versions', 'quality');\n" }]);
  assert.deepEqual(sequelize[0].statements, [".removeColumn('artifact_versions', 'quality')"]);
});

test("destructiveMigrations: net-added only — a pre-existing DROP does not count, an added index is nothing, a non-migration path is ignored", () => {
  assert.deepEqual(destructiveMigrations([{ file: "migrations/0001_init.sql", before: "DROP TABLE legacy;\n", after: "DROP TABLE legacy;\nCREATE INDEX idx ON t(a);\n" }]), []);
  assert.deepEqual(destructiveMigrations([{ file: "migrations/0001_init.sql", before: "", after: "CREATE TABLE t (a int);\n" }]), []);
  assert.deepEqual(destructiveMigrations([{ file: "src/repo.ts", before: null, created: true, after: "DROP TABLE artifact_versions;" }]), [], "not a migration path");
  // A second occurrence of the same statement is net-added; the statement is still named once.
  const twice = destructiveMigrations([{ file: "migrations/0002.sql", before: "DROP TABLE a;\n", after: "DROP TABLE a;\nDROP TABLE a;\n" }]);
  assert.deepEqual(twice[0].statements, ["DROP TABLE a"]);
  // An EDITED file with no baseline counts its whole content and says so.
  const whole = destructiveMigrations([{ file: "migrations/0003.sql", before: null, after: "DROP TABLE b;\n" }]);
  assert.equal(whole[0].wholeFile, true);
  assert.match(describeDestructiveMigration(whole[0]), /\(whole file — no baseline to diff against\)$/);
  assert.deepEqual(destructiveMigrations(null), []);
});

test("briefNamesMigration: the file, its directory, or the word — EN and RU; otherwise not", () => {
  const brief = "SF-026: реализуй плагин plugins/review-assistant. Файлы: packages/server/src/publish.ts, docs/plugins.md.";
  assert.equal(briefNamesMigration(brief, FIELD_MIGRATION), false, "the field's brief never mentioned a migration");
  assert.equal(briefNamesMigration("add a migration that drops the legacy `quality` column", FIELD_MIGRATION), true);
  assert.equal(briefNamesMigration("добавь миграцию, удаляющую колонку quality", FIELD_MIGRATION), true);
  assert.equal(briefNamesMigration("edit packages/server/migrations/ as needed", FIELD_MIGRATION), true, "its directory");
  assert.equal(briefNamesMigration("rewrite 0011_review_assistant_digest.sql", FIELD_MIGRATION), true, "its file");
  assert.equal(briefNamesMigration("", FIELD_MIGRATION), false);
});

const RUN1_BRIEF =
  "SF-026: реализуй плагин review-assistant. Начни с plugins/review-assistant/{fieldtrial-plugin.json, index.js}, " +
  "packages/server/src/plugins/context.ts, packages/server/src/routes/plugins.ts, packages/server/src/repo.ts, " +
  "packages/web/src/pages/Artifact.tsx, Dockerfile, docs/self-hosting.md, docs/plugins.md.";
const RUN1_TOUCHED = [
  "plugins/review-assistant/index.js",
  "plugins/review-assistant/fieldtrial-plugin.json",
  "packages/server/src/plugins/context.ts",
  "packages/server/src/routes/plugins.ts",
  "packages/server/src/repo.ts",
  "packages/web/src/pages/Artifact.tsx",
  "docs/plugins.md",
  "packages/server/src/publish.ts",
  "packages/core/src/artifact/paths.ts",
  FIELD_MIGRATION,
  "plugins/review-assistant/unit.test.mjs"
];

test("outOfBriefEdits: run 1's start list — the two files no part of the brief names, the migration and the created test excluded", () => {
  assert.ok(briefNamedPaths(RUN1_BRIEF).length >= 3, `a start list: ${briefNamedPaths(RUN1_BRIEF).join(", ")}`);
  const out = outOfBriefEdits(RUN1_BRIEF, RUN1_TOUCHED, { createdTests: createdTestFiles(["plugins/review-assistant/unit.test.mjs"]), excluded: [FIELD_MIGRATION] });
  assert.deepEqual(out, ["packages/core/src/artifact/paths.ts", "packages/server/src/publish.ts"]);
  assert.equal(
    describeOutOfBriefEdits(out),
    "ℹ️ 2 edited file(s) no part of the brief names: packages/core/src/artifact/paths.ts, packages/server/src/publish.ts — not a defect; review these first."
  );
  // Without the exclusions the migration would be listed too — the caller keeps the destructive line and this apart.
  assert.ok(outOfBriefEdits(RUN1_BRIEF, RUN1_TOUCHED).includes(FIELD_MIGRATION));
  assert.equal(describeOutOfBriefEdits([]), null);
});

test("outOfBriefEdits: a named directory covers what is under it; a basename or a suffix matches; fewer than three named paths say nothing", () => {
  const brief = "edit src/server/, config.json and the README.md";
  assert.deepEqual(outOfBriefEdits(brief, ["src/server/a.ts", "src/server/deep/b.ts", "app/config.json", "docs/README.md", "src/client/c.ts"]), ["src/client/c.ts"]);
  assert.deepEqual(outOfBriefEdits("fix publish.ts and paths.ts", ["packages/server/src/publish.ts", "packages/core/src/artifact/paths.ts", "other.ts"]), [], "two named paths is not a start list");
  assert.deepEqual(outOfBriefEdits("make it faster", ["a.js", "b.js", "c.js"]), []);
  assert.deepEqual(outOfBriefEdits(RUN1_BRIEF, []), []);
});
