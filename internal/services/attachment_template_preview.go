package services

import (
	"context"
	"fmt"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/labstack/echo/v5"

	"systemburo/internal/models"
)

// Сверка не читает заявки, документы и контакты из БД. Настройки и исходный
// файл остаются в памяти запроса до явного сохранения версии.
func (s *attachmentTemplateService) PreviewVersion(ctx context.Context, uaID int, file *multipart.FileHeader, req models.TemplateVersionRequest, long bool) ([]byte, error) {
	t, data, kind, err := s.buildTemplateVersion(s.db.WithContext(ctx), uaID, file, req)
	if err != nil {
		return nil, err
	}
	return renderTemplateSample(t, data, kind, long)
}

func validateTemplateGeneration(t models.AttachmentTemplate, data []byte, kind string) error {
	_, err := renderTemplateSample(t, data, kind, true)
	return err
}

func renderTemplateSample(t models.AttachmentTemplate, data []byte, kind string, long bool) ([]byte, error) {
	sample := sampleBlankContext(t, kind, long)
	out, err := (&attachmentBlankService{}).renderBlank(data, t, sample)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Не удалось заполнить бланк. Проверьте формулы и границы списков. Действующая версия не изменилась.")
	}
	return out, nil
}

// Большой пример проверяет вставку строк в каждом списке независимо.
// Размер ограничен, чтобы объём пробных данных не определялся произвольной
// координатой из файла. При больших диапазонах это проверка заполнения.
func sampleBlankContext(t models.AttachmentTemplate, kind string, long bool) *BlankContext {
	str := func(v string) *string { return &v }
	count, items := 3, 2
	if long {
		capacity := t.MaxListRows
		if capacity == 0 {
			capacity = t.ListEndRow - t.ListStartRow + 1
		}
		count = min(200, max(71, capacity+1))
		items = min(200, max(10, t.ItemsMaxListRows+1))
	}
	when := time.Date(2026, time.December, 10, 9, 0, 0, 0, time.UTC)
	c := &BlankContext{
		Application:  &models.Application{ApplicationNumber: str("20261210/001"), SendingDatetime: &when, ConfirmationDatetime: &when, Status: str("В работе"), Confirmation: str("Согласовано"), Message: str("Плановое обслуживание оборудования")},
		Organization: &models.Organization{Name: "Строительное управление"}, Company: &models.Company{Name: "Служба эксплуатации"},
		Sender:                 &models.User{LastName: str("Отправитель"), FirstName: str("Александр"), MiddleName: str("Иванович"), Phone: str("70000000000"), Email: str("example@example.invalid"), Position: str("Инженер")},
		Attachment:             &models.Attachment{AttachmentType: kind, AttachmentName: str("Пример заполнения"), EntryDateFrom: str("2026-12-10"), EntryDateTo: str("2026-12-12"), EntryTimeFrom: str("09:00"), EntryTimeTo: str("18:00")},
		AttachmentUnloadPlaces: []string{"Зона 1"}, CarUnloadPlaces: map[int][]string{}, CarPassageTables: map[int][]string{}, EmployeeTargetTables: map[int][]string{},
		Approvers:    []Approver{{LastName: "Согласующий", FirstName: "Алексей", MiddleName: "Иванович", Required: true}},
		CustomValues: map[int]string{}, Citizenships: map[int]string{1: "Россия"},
		documentRevisions: blankDocumentRevisions{submission: "№ 1", employees: map[int]string{}},
		ApplicationCars:   []ApplicationCarRow{{Mark: "ГАЗ", Number: "А 001 АА 777", SourceName: "Автозаявка"}},
	}
	for _, m := range t.Mappings {
		if id, e := strconv.Atoi(strings.TrimPrefix(m.FieldPath, "custom.")); e == nil {
			c.CustomValues[id] = "Пример заполнения"
		}
	}
	if kind == "items" {
		items = count
	}
	for i := 1; i <= items; i++ {
		name := fmt.Sprintf("Оборудование №%d", i)
		qty := i + 1
		c.ApplicationItems = append(c.ApplicationItems, ApplicationItemRow{Name: name, Count: &qty, SourceName: "Заявка на ввоз"})
		if kind == "items" {
			c.Items = append(c.Items, models.Item{ID: i, Name: &name, Count: &qty})
		}
	}
	for i := 1; i <= count; i++ {
		switch kind {
		case "people":
			citizenship := 1
			c.Employees = append(c.Employees, models.Employee{ID: i, LastName: str(fmt.Sprintf("Сотрудник %03d", i)), FirstName: str("Иван"), MiddleName: str("Петрович"), Position: str("Инженер"), CitizenshipID: &citizenship})
			c.EmployeeTargetTables[i] = []string{fmt.Sprintf("Пост %d", 1+(i-1)%2)}
			c.documentRevisions.employees[i] = "№ 1"
		case "cars":
			c.Cars = append(c.Cars, models.Car{ID: i, CarNumber: str(fmt.Sprintf("А %03d АА 777", i)), CarBrand: str("ГАЗ"), UnloadPlace: str("Зона 1")})
			c.CarUnloadPlaces[i] = []string{"Зона 1"}
			c.CarPassageTables[i] = []string{"Пост 1"}
		}
	}
	return c
}
