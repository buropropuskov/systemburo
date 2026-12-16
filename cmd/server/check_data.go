package main

import (
	"context"
	"fmt"
	"os"

	"systemburo/internal/config"
	"systemburo/internal/crypto"
	"systemburo/internal/database"
	"systemburo/internal/services"
)

const checkDataHelp = `Проверка читаемости данных без записи.

  server check-data

До обслуживания остановите изменения данных или используйте согласованный
снимок базы и файлов. Команда берёт действующий ключ из DATA_ENCRYPTION_KEY.
Проверяются контрольная запись, заполненные защищённые поля, поисковые свёртки
прочитанных полей и все вложения заявок в UPLOAD_PATH, включая непривязанные.
Старые открытые файлы проверяются по доступности и размеру.

Код 0 означает успешное чтение с текущим ключом. При ошибке код ненулевой,
счётчики могут быть неполными. Ключи и данные не изменяются.
Архив бланков, пакеты переноса и резервные копии требуют отдельной проверки.
Команда reencrypt переводит только записи базы, вложения остаются на прежнем ключе.
`

func runCheckData(args []string) int {
	if len(args) == 1 && (args[0] == "-help" || args[0] == "--help" || args[0] == "-h") {
		fmt.Print(checkDataHelp)
		return 0
	}
	if len(args) != 0 {
		fmt.Fprintln(os.Stderr, "Команда не принимает параметры. Справка — server check-data -help.")
		return 2
	}
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Не удалось загрузить параметры установки.")
		return 1
	}
	key, err := crypto.ParseHexKey(cfg.DataEncryptionKey)
	if err != nil || key == nil {
		fmt.Fprintln(os.Stderr, "Требуется действующий ключ шифрования.")
		return 1
	}
	db, err := openCleanupDB()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Нет соединения с базой.")
		return 1
	}

	report, err := database.CheckReadability(context.Background(), db, key, cfg.UploadPath, services.ApplicationFilesDir)
	fmt.Printf("Значений: %d, ошибок чтения: %d\n", report.Values, report.UnreadableValues)
	fmt.Printf("Проверено поисковых свёрток: %d, расхождений: %d\n", report.Indexes, report.InvalidIndexes)
	fmt.Printf("Вложений: %d, из них без шифрования: %d, ошибок чтения: %d\n",
		report.Files, report.UnencryptedFiles, report.UnreadableFiles)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Проверка не пройдена:", err)
		return 1
	}
	fmt.Println("Проверка с действующим ключом пройдена. Данные не изменены.")
	return 0
}
