package handlers

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"

	"systemburo/internal/apperr"
	"systemburo/internal/download"
	"systemburo/internal/export"
	"systemburo/internal/services"

	"github.com/labstack/echo/v5"
)

type applicationSelectionRequest struct {
	ids       map[int]bool
	revision  string
	withStats bool
}

// PreviewApplicationSelection возвращает видимые вложения и версию всей выборки.
func (h *ApplicationHandler) PreviewApplicationSelection(c *echo.Context) error {
	return h.applicationSelection(c, false)
}

// ExportApplicationSelection повторно проверяет выборку перед созданием книги.
func (h *ApplicationHandler) ExportApplicationSelection(c *echo.Context) error {
	return h.applicationSelection(c, true)
}

func (h *ApplicationHandler) applicationSelection(c *echo.Context, workbook bool) error {
	download.NoStore(c)
	username := GetUsername(c)
	if username == "" || GetUserID(c) <= 0 {
		return apperr.Unauthorized("Необходима авторизация")
	}
	filter, err := h.bindApplicationListFilter(c)
	if err != nil {
		return err
	}
	var input *applicationSelectionRequest
	if workbook {
		input, err = readApplicationSelection(c.Request())
		if err != nil {
			return err
		}
	}

	ctx, cancel := services.ResourcePreparationContext(c.Request().Context())
	rows, err := h.service.GetApplicationSelection(ctx, username, filter)
	cancel()
	if err != nil {
		return err
	}
	if rows == nil {
		rows = []services.ApplicationSelectionRow{}
	}
	// Версия охватывает все поля и порядок строк предпросмотра, включая
	// неотмеченные вложения. Данные для книги всегда берём заново на сервере.
	encoded, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(encoded)
	revision := hex.EncodeToString(sum[:])
	if input == nil {
		return RespondSuccess(c, map[string]any{"rows": rows, "revision": revision})
	}

	const changed = "Список вложений изменился. Обновите список и проверьте выбор."
	if input.revision != revision {
		return apperr.Conflict(changed)
	}
	selected := make([]services.ApplicationSelectionRow, 0, len(input.ids))
	for _, row := range rows {
		if input.ids[row.AttachmentID] {
			selected = append(selected, row)
			delete(input.ids, row.AttachmentID)
		}
	}
	if len(input.ids) != 0 {
		return apperr.Conflict(changed)
	}

	blob, err := selectionWorkbook(selected, input.withStats)
	if err != nil {
		return err
	}
	now := time.Now().In(services.MoscowLocation())
	name := "Вложения заявок_" + now.Format("02.01.2006") + ".xlsx"
	fallback := "application-attachments-" + now.Format("2006-01-02") + ".xlsx"
	c.Response().Header().Set(echo.HeaderContentDisposition,
		`attachment; filename="`+fallback+`"; filename*=UTF-8''`+url.PathEscape(name))
	return c.Blob(http.StatusOK, export.MIMEXLSX, blob)
}

func readApplicationSelection(r *http.Request) (*applicationSelectionRequest, error) {
	const maxBytes = 256 << 10
	const maxIDs = 10000
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return nil, apperr.New(http.StatusUnsupportedMediaType, "Передайте выбор вложений в формате JSON.")
	}
	tooLarge := apperr.New(http.StatusRequestEntityTooLarge, "Слишком большой запрос.")
	if r.ContentLength > maxBytes {
		return nil, tooLarge
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBytes+1))
	if len(body) > maxBytes {
		return nil, tooLarge
	}
	invalid := apperr.Validation("Не удалось прочитать выбор вложений. Проверьте данные запроса.")
	if err != nil {
		return nil, invalid
	}

	// Обычный Decode в структуру принимает повтор одного ключа и другие
	// регистры имени. Разрешаем только три точных ключа, каждый по одному разу.
	var ids []int
	var withStats *bool
	input := &applicationSelectionRequest{}
	fields := map[string]any{"attachment_ids": &ids, "revision": &input.revision, "with_stats": &withStats}
	d := json.NewDecoder(bytes.NewReader(body))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return nil, invalid
	}
	for d.More() {
		key, err := d.Token()
		name, ok := key.(string)
		if err != nil || !ok || fields[name] == nil || d.Decode(fields[name]) != nil {
			return nil, invalid
		}
		delete(fields, name)
	}
	if end, err := d.Token(); err != nil || end != json.Delim('}') {
		return nil, invalid
	}
	if _, err := d.Token(); err != io.EOF || strings.TrimSpace(input.revision) == "" {
		return nil, invalid
	}
	if _, omitted := fields["with_stats"]; !omitted {
		if withStats == nil {
			return nil, invalid
		}
		input.withStats = *withStats
	}
	if len(ids) == 0 || len(ids) > maxIDs {
		return nil, apperr.Validation("Выберите от 1 до 10 000 вложений.")
	}
	input.ids = make(map[int]bool, len(ids))
	for _, id := range ids {
		if id <= 0 || input.ids[id] {
			return nil, apperr.Validation("Укажите каждое выбранное вложение один раз.")
		}
		input.ids[id] = true
	}
	return input, nil
}
