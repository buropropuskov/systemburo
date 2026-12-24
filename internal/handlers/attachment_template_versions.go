package handlers

import (
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"

	"systemburo/internal/download"
	"systemburo/internal/export"
	"systemburo/internal/models"

	"github.com/labstack/echo/v5"
)

const templateConfigMaxBytes = 1 << 20

type templateVersionForm struct {
	id     int
	file   *multipart.FileHeader
	config models.TemplateVersionRequest
	long   bool
}

// BodyAdmission ограничивает весь запрос и удаляет временные файлы.
// Лимит самого XLSX проверяет readTemplate с настройкой UPLOAD_MAX_FILE_SIZE.
func parseTemplateVersion(c *echo.Context) (*templateVersionForm, error) {
	id, err := ParseID(c, "id")
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Некорректный номер вида вложения")
	}
	r := c.Request()
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		if errors.Is(err, multipart.ErrMessageTooLarge) {
			return nil, echo.NewHTTPError(http.StatusRequestEntityTooLarge, "Слишком большой запрос")
		}
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Не удалось прочитать форму шаблона")
	}
	form := r.MultipartForm
	values := form.Value["config"]
	if len(values) != 1 {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Передайте настройки шаблона один раз")
	}
	if len(values[0]) > templateConfigMaxBytes {
		return nil, echo.NewHTTPError(http.StatusRequestEntityTooLarge, "Размер настроек шаблона превышает 1 МБ")
	}
	var config *models.TemplateVersionRequest
	if err := json.Unmarshal([]byte(values[0]), &config); err != nil || config == nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Некорректный формат настроек шаблона")
	}
	input := &templateVersionForm{id: id, config: *config}
	files := form.File["file"]
	if len(form.File) > 1 || (len(form.File) == 1 && len(files) != 1) || len(form.Value["file"]) != 0 {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Допускается один файл шаблона в поле file")
	}
	if len(files) == 1 {
		input.file = files[0]
		if input.file.Size == 0 || !strings.HasSuffix(strings.ToLower(input.file.Filename), ".xlsx") {
			return nil, echo.NewHTTPError(http.StatusBadRequest, "Выберите непустой файл .xlsx")
		}
	}
	if flags := form.Value["long"]; len(flags) != 0 {
		if len(flags) != 1 || (flags[0] != "true" && flags[0] != "false") {
			return nil, echo.NewHTTPError(http.StatusBadRequest, "Некорректный режим предпросмотра")
		}
		input.long = flags[0] == "true"
	}
	return input, nil
}

// SaveVersion godoc
// @Summary      Создать версию шаблона бланка
// @Tags         attachment-templates
// @Accept       multipart/form-data
// @Produce      json
// @Security     BearerAuth
// @Param        id path int true "ID вида вложения"
// @Param        config formData string true "Настройки версии в JSON"
// @Param        file formData file false "Новый файл .xlsx"
// @Success      200 {object} Response{data=models.AttachmentTemplate}
// @Router       /attachments/{id}/template/versions [post]
func (h *AttachmentTemplateHandler) SaveVersion(c *echo.Context) error {
	input, err := parseTemplateVersion(c)
	if err != nil {
		return err
	}
	template, err := h.service.SaveVersion(c.Request().Context(), input.id, input.file, input.config, GetUserID(c))
	if err != nil {
		return err
	}
	return RespondSuccess(c, template)
}

// PreviewVersion godoc
// @Summary      Скачать пример заполнения шаблона без сохранения версии
// @Tags         attachment-templates
// @Accept       multipart/form-data
// @Produce      application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
// @Security     BearerAuth
// @Param        id path int true "ID вида вложения"
// @Param        config formData string true "Настройки версии в JSON"
// @Param        file formData file false "Новый файл .xlsx"
// @Param        long formData bool false "Длинный список"
// @Success      200 {file} binary
// @Router       /attachments/{id}/template/preview [post]
func (h *AttachmentTemplateHandler) PreviewVersion(c *echo.Context) error {
	download.NoStore(c)
	input, err := parseTemplateVersion(c)
	if err != nil {
		return err
	}
	blob, err := h.service.PreviewVersion(c.Request().Context(), input.id, input.file, input.config, input.long)
	if err != nil {
		return err
	}
	c.Response().Header().Set(echo.HeaderContentDisposition,
		`attachment; filename="preview.xlsx"; filename*=UTF-8''`+url.PathEscape("Предпросмотр бланка.xlsx"))
	return c.Blob(http.StatusOK, export.MIMEXLSX, blob)
}
