package services

import (
	"context"
	"strconv"

	"systemburo/internal/apperr"
	"systemburo/internal/models"
)

const (
	blankSubmissionRevisionField = "application.pd_document_revision"
	blankEmployeeRevisionField   = "employee.pd_document_revision"
)

type blankDocumentRevisions struct {
	submission string
	employees  map[int]string
}

func savedBlankRevision(revision string) string {
	if revision == "" {
		return "Редакция не зафиксирована"
	}
	return revision
}

// loadBlankDocumentRevisions reads only saved confirmations for this application.
// A row is attributed to a confirmation only if the operation captured its ID.
func (s *attachmentBlankService) loadBlankDocumentRevisions(ctx context.Context, bctx *BlankContext, mappings []models.AttachmentTemplateMapping) error {
	var submissionMapped, employeesMapped bool
	for _, mapping := range mappings {
		switch mapping.FieldPath {
		case blankSubmissionRevisionField:
			submissionMapped = true
		case blankEmployeeRevisionField:
			employeesMapped = len(bctx.Employees) != 0
		}
	}
	if !submissionMapped && !employeesMapped {
		return nil
	}

	query := s.db.WithContext(ctx).Where("application_id = ?", bctx.Application.ID)
	if employeesMapped {
		var supplementIDs []int
		for _, employee := range bctx.Employees {
			if employee.SupplementID != nil {
				supplementIDs = append(supplementIDs, *employee.SupplementID)
			}
		}
		query = query.Select("supplement_id", "document_version", "publication_id", "rows")
		if len(supplementIDs) != 0 {
			query = query.Where("(supplement_id IS NULL OR supplement_id IN ?)", supplementIDs)
		} else {
			query = query.Where("supplement_id IS NULL")
		}
	} else {
		query = query.Select("supplement_id", "document_version", "publication_id").Where("supplement_id IS NULL")
	}

	var confirmations []models.ApplicationConfirmation
	if err := query.Find(&confirmations).Error; err != nil {
		return apperr.Internal("Не удалось загрузить редакцию документа для бланка", err)
	}

	type employeeOperation struct{ employeeID, supplementID int }
	employeeVersions := make(map[employeeOperation]string)
	for _, confirmation := range confirmations {
		revision := "№ " + strconv.Itoa(confirmation.DocumentVersion)
		if confirmation.PublicationID != nil {
			revision = "Политика " + revision
		}
		supplementID := 0
		if confirmation.SupplementID == nil {
			bctx.documentRevisions.submission = revision
		} else {
			supplementID = *confirmation.SupplementID
		}
		for _, row := range confirmation.Rows {
			if row.Kind == "employee" {
				employeeVersions[employeeOperation{row.ID, supplementID}] = revision
			}
		}
	}
	bctx.documentRevisions.employees = make(map[int]string, len(bctx.Employees))
	for _, employee := range bctx.Employees {
		supplementID := 0
		if employee.SupplementID != nil {
			supplementID = *employee.SupplementID
		}
		bctx.documentRevisions.employees[employee.ID] = employeeVersions[employeeOperation{employee.ID, supplementID}]
	}
	return nil
}
