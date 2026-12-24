package database

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"systemburo/internal/crypto"
)

func TestCheckReadabilityFiles(t *testing.T) {
	dir := t.TempDir()
	const folder, name = "files", "test.bin"
	require.NoError(t, os.Mkdir(filepath.Join(dir, folder), 0700))
	path := filepath.Join(dir, folder, name)
	plain := bytes.Repeat([]byte("test"), 36000)
	key := testKey(10)
	var buf bytes.Buffer
	w, err := crypto.NewStreamWriter(&buf, key)
	require.NoError(t, err)
	_, err = w.Write(plain)
	require.NoError(t, err)
	require.NoError(t, w.Close())

	size := int64(len(plain))
	check := func(encrypted bool) bool {
		return readableAttachment(dir, folder, name, size, encrypted, key)
	}
	require.False(t, check(true))
	require.NoError(t, os.WriteFile(path, plain, 0600))
	require.True(t, check(false))
	require.False(t, check(true))
	require.False(t, readableAttachment(dir, folder, "../files/"+name, size, false, key))
	require.NoError(t, os.WriteFile(path, buf.Bytes(), 0600))
	require.True(t, check(true))
	require.False(t, check(false))
	require.False(t, readableAttachment(dir, folder, name, size+1, true, key))
	require.False(t, readableAttachment(dir, folder, name, size, true, testKey(11)))
	require.NoError(t, os.Truncate(path, int64(buf.Len()-1)))
	require.False(t, check(true))
}
