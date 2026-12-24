package database

import "gorm.io/gorm"

// InstallPublicationConstraints runs after the tables and nullable FKs exist.
// The FK checks identity. These guards also enforce purpose and the saved snapshot.
func InstallPublicationConstraints(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		for _, ddl := range []string{
			`CREATE OR REPLACE FUNCTION guard_publication_update() RETURNS trigger
			LANGUAGE plpgsql AS $$
			BEGIN
				IF TG_OP = 'DELETE' THEN
					RAISE EXCEPTION 'published edition cannot be deleted' USING ERRCODE = '23514';
				END IF;
				-- The author's FK may be cleared when a user is deleted.
				IF (NEW.id, NEW.kind, NEW.version, NEW.text, NEW.hash, NEW.published_at)
					IS DISTINCT FROM (OLD.id, OLD.kind, OLD.version, OLD.text, OLD.hash, OLD.published_at)
					OR (NEW.author_id IS NOT NULL AND NEW.author_id IS DISTINCT FROM OLD.author_id) THEN
					RAISE EXCEPTION 'published edition is immutable' USING ERRCODE = '23514';
				END IF;
				RETURN NEW;
			END $$`,
			`CREATE OR REPLACE TRIGGER publication_immutable BEFORE UPDATE OR DELETE ON legal_document_publications
				FOR EACH ROW EXECUTE FUNCTION guard_publication_update()`,
			`CREATE OR REPLACE FUNCTION guard_publication_reference() RETURNS trigger
			LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
			DECLARE pub legal_document_publications%ROWTYPE;
			BEGIN
				IF TG_OP = 'UPDATE' AND NEW.publication_id IS DISTINCT FROM OLD.publication_id THEN
					RAISE EXCEPTION 'publication reference is immutable' USING ERRCODE = '23514';
				END IF;
				IF NEW.publication_id IS NULL THEN RETURN NEW; END IF;
				SELECT * INTO pub FROM legal_document_publications WHERE id = NEW.publication_id;
				IF NOT FOUND OR pub.kind <> TG_ARGV[0] THEN
					RAISE EXCEPTION 'invalid document publication' USING ERRCODE = '23514';
				END IF;
				IF TG_TABLE_NAME <> 'policy_acknowledgements' THEN
					IF (NEW.document_version, NEW.document_hash) IS DISTINCT FROM (pub.version, pub.hash) THEN
						RAISE EXCEPTION 'document edition mismatch' USING ERRCODE = '23514';
					END IF;
				END IF;
				RETURN NEW;
			END $$`,
			`CREATE OR REPLACE TRIGGER application_policy_check BEFORE INSERT OR UPDATE OF publication_id, document_version, document_hash
				ON application_confirmations FOR EACH ROW EXECUTE FUNCTION guard_publication_reference('policy')`,
			`CREATE OR REPLACE TRIGGER personal_consent_check BEFORE INSERT OR UPDATE OF publication_id, document_version, document_hash
				ON pd_consents FOR EACH ROW EXECUTE FUNCTION guard_publication_reference('consent')`,
			`CREATE OR REPLACE TRIGGER policy_ack_check BEFORE INSERT OR UPDATE OF publication_id
				ON policy_acknowledgements FOR EACH ROW EXECUTE FUNCTION guard_publication_reference('policy')`,
		} {
			if err := tx.Exec(ddl).Error; err != nil {
				return err
			}
		}
		return nil
	})
}
