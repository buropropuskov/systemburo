package models

import "time"

// LegalDocumentPublication is an immutable edition. Each kind has its own numbering.
// Legacy records have no publication ID: a version alone cannot identify old text.
type LegalDocumentPublication struct {
	ID          int
	Kind        string    `gorm:"size:16;not null;uniqueIndex:uidx_publication_kind_version;check:publication_kind_valid,kind IN ('policy','consent')"`
	Version     int       `gorm:"not null;uniqueIndex:uidx_publication_kind_version;check:publication_version_positive,version > 0"`
	Text        string    `gorm:"type:text;not null;check:publication_text_present,btrim(text) <> ''"`
	Hash        string    `gorm:"size:64;not null;check:publication_hash_matches,hash = encode(sha256(convert_to(text,'UTF8')),'hex')"`
	PublishedAt time.Time `gorm:"not null"`
	AuthorID    *int      `gorm:"index"`
	Author      *User     `gorm:"constraint:OnDelete:SET NULL" json:"-"`
}

// PolicyAcknowledgement records reading a policy separately from granting consent.
type PolicyAcknowledgement struct {
	ID             int
	UserID         int                      `gorm:"not null;uniqueIndex:uidx_policy_ack_user_publication"`
	User           User                     `gorm:"constraint:OnDelete:CASCADE" json:"-"`
	PublicationID  int                      `gorm:"not null;uniqueIndex:uidx_policy_ack_user_publication;index"`
	Publication    LegalDocumentPublication `gorm:"constraint:OnDelete:RESTRICT" json:"-"`
	AcknowledgedAt time.Time                `gorm:"not null"`
}
