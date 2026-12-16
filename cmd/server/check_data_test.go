package main

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestCheckDataArguments(t *testing.T) {
	require.Zero(t, runCheckData([]string{"-help"}))
	for _, args := range [][]string{{"-apply"}, {"-old-key", "example"}, {"-help", "extra"}} {
		require.Equal(t, 2, runCheckData(args))
	}
}
