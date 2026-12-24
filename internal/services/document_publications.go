package services

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"time"

	"systemburo/internal/models"

	"github.com/labstack/echo/v5"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Read both editions in one snapshot. Before the first publication the
// existing settings are authoritative, including installations with no text.
func loadPublications(db *gorm.DB, settings *models.PDConsentSettings) error {
	var docs []models.LegalDocumentPublication
	if err := db.Raw("SELECT DISTINCT ON (kind) * FROM legal_document_publications ORDER BY kind, version DESC").Scan(&docs).Error; err != nil {
		return err
	}
	if len(docs) == 0 {
		return nil
	}
	if len(docs) != 2 {
		return errors.New("incomplete document publications")
	}
	for _, p := range docs {
		at := p.PublishedAt.UTC().Format(time.RFC3339)
		if p.Kind == "policy" {
			settings.Policy = &models.PublishedDocument{ID: p.ID, Version: p.Version, Text: p.Text, Hash: p.Hash, VersionAt: at}
		} else {
			settings.PublicationID = &p.ID
			settings.Text, settings.Version, settings.VersionAt = p.Text, p.Version, at
		}
	}
	return nil
}

func publishEdition(tx *gorm.DB, kind string, version int, text string, actor []int) error {
	if len(actor) != 1 || actor[0] <= 0 {
		return echo.NewHTTPError(http.StatusForbidden, "Не удалось определить автора публикации")
	}
	if !hasVisibleText(text) || len(text) > PDConsentTextMaxBytes {
		return echo.NewHTTPError(http.StatusBadRequest, "Проверьте текст и размер документа")
	}
	sum := sha256.Sum256([]byte(text))
	return tx.Create(&models.LegalDocumentPublication{Kind: kind, Version: version, Text: text, Hash: hex.EncodeToString(sum[:]), AuthorID: &actor[0], PublishedAt: time.Now().UTC()}).Error
}

type ConsentEdit struct {
	ActorID    int
	ExpectedID int
}

// InitialConsent allows both texts to change atomically on the first publication.
type InitialConsent struct {
	Text         string `json:"text"`
	ExpectedHash string `json:"expected_hash"`
}

// The first policy starts a separate consent series above every legacy version.
// Subsequent policies never change personal consent or its collection switch.
func (s *settingsService) PublishPolicy(ctx context.Context, text string, expectedID, actor int, initial *InitialConsent) error {
	return s.updateConsentSettings(ctx, func(tx *gorm.DB, current *models.PDConsentSettings) ([]models.SystemSetting, error) {
		version, id := 1, 0
		if p := current.Policy; p != nil {
			version, id = p.Version+1, p.ID
		}
		if expectedID != id {
			return nil, echo.NewHTTPError(http.StatusConflict, "Политика изменилась. Обновите страницу и проверьте текст.")
		}
		if initial != nil {
			if current.Policy != nil || initial.ExpectedHash != consentRequirement(current).Hash {
				return nil, echo.NewHTTPError(http.StatusConflict, "Документы изменились. Обновите страницу и проверьте текст.")
			}
			current.Text = initial.Text
		}
		if current.Policy != nil && current.Policy.Text == text {
			return nil, nil
		}
		if !hasVisibleText(current.Text) {
			return nil, echo.NewHTTPError(http.StatusBadRequest, "Сначала сохраните текст личного согласия")
		}
		if err := publishEdition(tx, "policy", version, text, []int{actor}); err != nil {
			return nil, err
		}
		if current.Policy != nil {
			return nil, nil
		}
		var prior int
		if err := tx.Model(&models.PDConsent{}).Where("consent_type = ?", ConsentTypePDProcessing).Select("COALESCE(MAX(document_version),0)").Scan(&prior).Error; err != nil {
			return nil, err
		}
		prior = max(prior, current.Version)
		if err := publishEdition(tx, "consent", prior+1, current.Text, []int{actor}); err != nil {
			return nil, err
		}
		rows := nextConsentRevision(prior)
		if initial != nil {
			rows = append(rows, models.SystemSetting{Key: pdConsentTextKey, Value: current.Text, Type: "html"})
		}
		return rows, nil
	})
}

func PolicyAcknowledged(db *gorm.DB, userID, publicationID int) (bool, error) {
	var found bool
	err := db.Raw("SELECT EXISTS(SELECT 1 FROM policy_acknowledgements WHERE user_id = ? AND publication_id = ?)", userID, publicationID).Scan(&found).Error
	return found, err
}

func AcknowledgePolicy(db *gorm.DB, userID int, shown models.PDConsentRevision) error {
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock_shared(?)", pdConsentRevisionLock).Error; err != nil {
			return err
		}
		current, err := readConsentSettings(tx)
		if err != nil {
			return err
		}
		p := current.Policy
		if p == nil || shown.PublicationID == nil || *shown.PublicationID != p.ID || shown.Hash != p.Hash || shown.Version != p.Version {
			return echo.NewHTTPError(http.StatusConflict, "Политика изменилась. Прочитайте новую редакцию.")
		}
		return tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "user_id"}, {Name: "publication_id"}}, DoNothing: true}).Create(&models.PolicyAcknowledgement{UserID: userID, PublicationID: p.ID, AcknowledgedAt: time.Now().UTC()}).Error
	})
}
