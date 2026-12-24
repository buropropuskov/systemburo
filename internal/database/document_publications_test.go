package database_test

import (
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"systemburo/internal/database"
)

func TestDocumentPublicationMigration(t *testing.T) {
	tx := openEntityPeriodTestDB(t).Begin()
	require.NoError(t, tx.Error)
	defer func() { require.NoError(t, tx.Rollback().Error) }()
	schema := "publication_" + uuid.New().String()[:8]
	exec := func(sql string) { t.Helper(); require.NoError(t, tx.Exec(sql).Error) }
	exec("CREATE SCHEMA " + schema)
	exec("SET LOCAL search_path = " + schema + ", pg_catalog")
	var active string
	require.NoError(t, tx.Raw("SELECT current_schema()").Scan(&active).Error)
	require.Equal(t, schema, active)
	// Minimal old rows, including two distinct texts with the same revision.
	exec("CREATE TABLE user_types (id bigserial PRIMARY KEY)")
	exec("INSERT INTO user_types (id) VALUES (1)")
	exec("CREATE TABLE users (id bigserial PRIMARY KEY, type_id bigint DEFAULT 1)")
	exec("INSERT INTO users (id) VALUES (10),(11)")
	exec("CREATE TABLE applications (id bigserial PRIMARY KEY)")
	exec("INSERT INTO applications (id) VALUES (10),(11),(12)")
	exec("CREATE TABLE pd_consents (id bigserial PRIMARY KEY,user_id bigint NOT NULL,consent_type varchar(50) NOT NULL,granted boolean NOT NULL,document_version bigint NOT NULL,document_hash varchar(64))")
	exec("INSERT INTO pd_consents(user_id,consent_type,granted,document_version) VALUES(10,'pd_processing',true,22)")
	exec("CREATE TABLE application_confirmation_documents(version bigint, hash varchar(64), text text NOT NULL, PRIMARY KEY(version,hash))")
	exec("INSERT INTO application_confirmation_documents SELECT 22, encode(sha256(convert_to(v,'UTF8')),'hex'), v FROM (VALUES ('Один'),('Два')) AS old(v)")
	exec("CREATE TABLE application_confirmations(id bigserial PRIMARY KEY, application_id bigint NOT NULL,confirmed_at timestamptz NOT NULL,document_version bigint NOT NULL,document_hash varchar(64) NOT NULL)")
	exec("INSERT INTO application_confirmations(application_id,confirmed_at,document_version,document_hash) SELECT CASE WHEN text='Один' THEN 10 ELSE 11 END, '2026-01-01 UTC',version,hash FROM application_confirmation_documents")

	migrate := func() {
		t.Helper()
		require.NoError(t, tx.AutoMigrate(database.AllModels()...))
		require.NoError(t, database.InstallPublicationConstraints(tx))
	}
	migrate()
	const publish = "INSERT INTO legal_document_publications(kind,version,text,hash,published_at,author_id) SELECT '%s',version,text,hash,'2026-01-01 UTC',11 FROM application_confirmation_documents WHERE text='Один'"
	exec(fmt.Sprintf(publish, "policy"))
	exec(fmt.Sprintf(publish, "consent"))
	const ack = "INSERT INTO policy_acknowledgements(user_id,publication_id,acknowledged_at) SELECT 10,id,'2026-01-02 UTC' FROM legal_document_publications WHERE kind='%s'"
	exec(fmt.Sprintf(ack, "policy"))
	const confirm = "INSERT INTO application_confirmations(application_id,confirmed_at,document_version,document_hash,publication_id) SELECT 12,'2026-01-02 UTC',version,hash,id FROM legal_document_publications WHERE kind='%s'"
	const grant = "INSERT INTO pd_consents(user_id,consent_type,granted,document_version,document_hash,publication_id) SELECT 10,'pd_processing',true,version,hash,id FROM legal_document_publications WHERE kind='%s'"
	reject := func(sql, code string) {
		t.Helper()
		err := tx.Transaction(func(sp *gorm.DB) error { return sp.Exec(sql).Error })
		var pg *pgconn.PgError
		require.ErrorAs(t, err, &pg)
		require.Equal(t, code, pg.Code)
	}
	reject("DELETE FROM legal_document_publications WHERE kind='consent'", "23514")
	reject("INSERT INTO legal_document_publications(kind,version,text,hash,published_at) VALUES ('policy',23,'Другой текст','bad','2026-01-02 UTC')", "23514")
	reject(fmt.Sprintf(ack, "consent"), "23514")
	reject(fmt.Sprintf(ack, "policy"), "23505")
	reject(fmt.Sprintf(publish, "policy"), "23505")
	reject(fmt.Sprintf(confirm, "consent"), "23514")
	reject(fmt.Sprintf(grant, "policy"), "23514")
	exec(fmt.Sprintf(confirm, "policy"))
	exec(fmt.Sprintf(grant, "consent"))
	migrate()
	reject("UPDATE legal_document_publications SET version=23", "23514")
	reject("UPDATE application_confirmations SET publication_id=NULL WHERE application_id=12", "23514")
	reject("UPDATE pd_consents SET document_version=23 WHERE publication_id IS NOT NULL", "23514")
	reject("DELETE FROM legal_document_publications WHERE kind='consent'", "23514")
	exec("DELETE FROM users WHERE id=11")
	for sql, want := range map[string]int{
		"SELECT count(*) FROM pd_consents WHERE publication_id IS NULL AND document_hash IS NULL AND document_version=22":          1,
		"SELECT count(DISTINCT document_hash) FROM application_confirmations WHERE publication_id IS NULL AND document_version=22": 2,
		"SELECT count(*) FROM legal_document_publications WHERE author_id IS NULL":                                                 2,
		"SELECT count(*) FROM policy_acknowledgements":                                                                             1,
		"SELECT count(*) FROM application_confirmations WHERE publication_id IS NOT NULL":                                          1,
	} {
		var n int
		require.NoError(t, tx.Raw(sql).Scan(&n).Error)
		require.Equal(t, want, n, sql)
	}
}
