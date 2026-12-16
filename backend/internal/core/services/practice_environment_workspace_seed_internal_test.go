package services

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"testing"

	"solv-backend/internal/core/domain"
)

// Un contador distinto no invalida la siembra: el snapshot es la fuente de
// verdad y su huella ya se comprobó. Pasa con versiones publicadas por código
// anterior, que contaban un byte menos.
func TestWorkspaceSeedFromVersionToleraContadoresViejos(t *testing.T) {
	snapshot := "# === FILE: main.py ===\nprint(1)\n"
	sum := sha256.Sum256([]byte(snapshot))
	version := &domain.WorkspaceProjectVersion{
		ID:            "version-v1",
		TextSnapshot:  snapshot,
		ContentSHA256: hex.EncodeToString(sum[:]),
		FileCount:     3,
		TotalBytes:    1,
	}

	seed, err := workspaceSeedFromVersion(version)
	if err != nil {
		t.Fatalf("los contadores viejos no debían rechazar la siembra: %v", err)
	}
	if len(seed.Files) != 1 || seed.Files[0].Path != "main.py" {
		t.Fatalf("esperaba un archivo main.py, obtuve %+v", seed.Files)
	}
}

func TestWorkspaceSeedFromVersionRejectsInvalidHashAndSnapshot(t *testing.T) {
	version := &domain.WorkspaceProjectVersion{
		ID:            "version-v1",
		TextSnapshot:  "# === FILE: main.py ===\nprint(1)\n",
		ContentSHA256: "hash-que-no-corresponde",
	}
	if _, err := workspaceSeedFromVersion(version); !errors.Is(err, domain.ErrWorkspaceSeedVersionInvalid) {
		t.Fatalf("un hash distinto debía rechazarse, obtuvo %v", err)
	}
	if _, err := workspaceSeedFromVersion(&domain.WorkspaceProjectVersion{ID: "vacio"}); !errors.Is(err, domain.ErrWorkspaceSeedVersionInvalid) {
		t.Fatalf("una versión vacía debía rechazarse, obtuvo %v", err)
	}
}
