package database

import (
	"context"
	"crypto/hmac"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"gorm.io/gorm"

	"systemburo/internal/crypto"
	"systemburo/internal/upload"
)

// ReadabilityReport содержит только счётчики. Значения, ключи, имена файлов
// и идентификаторы записей не попадают в отчёт и сообщения об ошибках.
type ReadabilityReport struct {
	Values, UnreadableValues int64
	Indexes, InvalidIndexes  int64
	Files, UnreadableFiles   int64
	UnencryptedFiles         int64
}

// CheckReadability проверяет текущий ключ без запуска сервера, миграций
// и заполнения данных. Для файлов нужен стабильный снимок каталога загрузок.
func CheckReadability(ctx context.Context, db *gorm.DB, key []byte, uploadDir, fileDir string) (ReadabilityReport, error) {
	var report ReadabilityReport
	if len(key) != 32 {
		return report, errors.New("требуется действующий ключ шифрования")
	}
	pool, err := db.DB()
	if err != nil {
		return report, errors.New("нет соединения с базой")
	}
	tx, err := pool.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return report, errors.New("не удалось открыть снимок базы")
	}
	defer tx.Rollback()

	var probe string
	if err := tx.QueryRowContext(ctx, "SELECT value FROM system_settings WHERE key = $1", encryptionCanaryKey).Scan(&probe); err != nil {
		return report, errors.New("контрольная запись недоступна")
	}
	if verdict, err := decideCanary(probe, true, key); err != nil || verdict != canaryOK {
		return report, errors.New("ключ не подтверждён контрольной записью")
	}

	for _, table := range encryptedTables {
		for _, col := range table.columns {
			if err := report.checkColumn(ctx, tx, table.name, col, key); err != nil {
				return report, errors.New("не удалось завершить чтение полей")
			}
		}
	}
	if err := report.checkFiles(ctx, tx, key, uploadDir, fileDir); err != nil {
		return report, errors.New("не удалось завершить чтение списка вложений")
	}
	if err := tx.Rollback(); err != nil {
		return report, errors.New("не удалось завершить проверку")
	}
	if report.UnreadableValues+report.InvalidIndexes+report.UnreadableFiles != 0 {
		return report, errors.New("обнаружены ошибки чтения или несоответствия поисковых индексов")
	}
	return report, nil
}

func (r *ReadabilityReport) checkColumn(ctx context.Context, tx *sql.Tx, table string, col encryptedColumn, key []byte) error {
	// Имена берутся только из реестра encryptedTables. Учитываем и оставшиеся
	// после очистки поля свёртки. Читаем по одной строке без хуков моделей.
	index := "''"
	if col.hmac != "" {
		index = col.hmac
	}
	query := fmt.Sprintf("SELECT %s, %s FROM %s WHERE %s <> '' OR %s <> ''",
		col.value, index, table, col.value, index)
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var value, digest sql.NullString
		if err := rows.Scan(&value, &digest); err != nil {
			return err
		}
		if value.String == "" {
			r.Indexes++
			r.InvalidIndexes++
			continue
		}
		r.Values++
		plain, err := crypto.Decrypt(value.String, key)
		if err != nil {
			r.UnreadableValues++
			continue
		}
		if col.hmac != "" {
			r.Indexes++
			want := computeColumnHMAC(plain, key, col.normalize)
			if !hmac.Equal([]byte(digest.String), []byte(want)) {
				r.InvalidIndexes++
			}
		}
	}
	return rows.Err()
}

func (r *ReadabilityReport) checkFiles(ctx context.Context, tx *sql.Tx, key []byte, uploadDir, fileDir string) error {
	rows, err := tx.QueryContext(ctx, "SELECT stored_name, file_size, encrypted FROM application_files")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		var size int64
		var encrypted bool
		if err := rows.Scan(&name, &size, &encrypted); err != nil {
			return err
		}
		r.Files++
		if !encrypted {
			r.UnencryptedFiles++
		}
		if !readableAttachment(uploadDir, fileDir, name, size, encrypted, key) {
			r.UnreadableFiles++
		}
	}
	return rows.Err()
}

func readableAttachment(uploadDir, fileDir, name string, size int64, encrypted bool, key []byte) bool {
	path, err := upload.StoredPath(uploadDir, fileDir, name)
	if err != nil {
		return false
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	f, err := os.OpenInRoot(uploadDir, filepath.Join(fileDir, name))
	if err != nil {
		return false
	}
	defer f.Close()
	// Штатный читатель допускает старые открытые файлы. Здесь нельзя
	// принять потерю заголовка за успешную расшифровку.
	var header [4]byte
	n, err := f.ReadAt(header[:], 0)
	if (err != nil && !errors.Is(err, io.EOF)) || crypto.IsStreamEncrypted(header[:n]) != encrypted {
		return false
	}
	var src io.Reader = f
	if encrypted {
		src, err = crypto.NewStreamReader(f, key)
		if err != nil {
			return false
		}
	}
	// Только чтение до конца проверяет последний блок и завершение потока.
	read, err := io.Copy(io.Discard, src)
	return err == nil && read == size
}
