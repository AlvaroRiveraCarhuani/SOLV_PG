// Comando de una sola pasada: completa `submissions.ast_result` en las
// entregas bloqueadas anteriores al recibo firmado. Antes de ese cambio el
// navegador no enviaba la evidencia y la columna quedó en `{}`, así que el
// detalle de la entrega no podía explicar qué regla bloqueó el código.
//
// Uso:
//
//	go run ./cmd/backfillast -dry-run          # informa sin escribir
//	go run ./cmd/backfillast -dsn "$DATABASE_URL"
//
// Necesita el binario de Semgrep en PATH o en $HOME/.local/bin, igual que el
// backend. Si el lenguaje no tiene reglas o el escaneo falla, cae al analizador
// por expresiones regulares del ejercicio.
package main

import (
	"database/sql"
	"encoding/json"
	"flag"
	"log"
	"os"

	_ "github.com/lib/pq"

	"solv-backend/internal/core/domain"
	"solv-backend/internal/core/services"
)

type pendingRow struct {
	id        string
	tenantID  string
	code      string
	language  string
	configRaw []byte
}

func main() {
	var dsn, rulesDir string
	var dryRun bool
	flag.StringVar(&dsn, "dsn", "", "database DSN")
	flag.StringVar(&rulesDir, "rules", "internal/infrastructure/semgrep/rules", "directorio de reglas Semgrep")
	flag.BoolVar(&dryRun, "dry-run", false, "solo informar, sin escribir en la base")
	flag.Parse()

	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL")
	}
	if dsn == "" {
		dsn = os.Getenv("TEST_DB_DSN")
	}
	if dsn == "" {
		log.Fatal("Falta -dsn, DATABASE_URL o TEST_DB_DSN")
	}

	db, err := sql.Open("postgres", dsn)
	if err != nil {
		log.Fatalf("No se pudo conectar a la base: %v", err)
	}
	defer func() { _ = db.Close() }()

	rows, err := db.Query(`
		SELECT s.id, s.tenant_id, s.code,
		       COALESCE(ex.language, 'python') AS language,
		       COALESCE(ex.config, '{}'::jsonb) AS config
		FROM submissions s
		JOIN exercises ex ON ex.id = s.exercise_id
		WHERE s.verdict IN ('AST_BLOCKED', 'AST_VIOLATION')
		  AND (s.ast_result IS NULL OR s.ast_result = '{}'::jsonb)
		ORDER BY s.submitted_at
	`)
	if err != nil {
		log.Fatalf("No se pudo leer las entregas bloqueadas: %v", err)
	}
	defer func() { _ = rows.Close() }()

	worker := services.NewSemgrepWorker(nil, nil, rulesDir)
	analyzer := services.NewStaticASTAnalyzer()

	var updated, skipped, failed int
	for rows.Next() {
		var row pendingRow
		if err := rows.Scan(&row.id, &row.tenantID, &row.code, &row.language, &row.configRaw); err != nil {
			log.Fatalf("No se pudo leer una fila: %v", err)
		}

		evidence := buildEvidence(worker, analyzer, row)
		if len(evidence) == 0 {
			skipped++
			log.Printf("[backfillast] sin evidencia reconstruible: entrega %s (%s)", row.id, row.language)
			continue
		}

		if dryRun {
			updated++
			log.Printf("[backfillast] (dry-run) entrega %s -> %s", row.id, string(evidence))
			continue
		}

		if _, err := db.Exec(
			`UPDATE submissions SET ast_result = $1 WHERE id = $2 AND tenant_id = $3`,
			evidence, row.id, row.tenantID,
		); err != nil {
			failed++
			log.Printf("[backfillast] no se pudo actualizar la entrega %s: %v", row.id, err)
			continue
		}
		updated++
	}

	log.Printf("[backfillast] listo: %d actualizadas, %d sin evidencia, %d con error, dry-run=%t", updated, skipped, failed, dryRun)
}

// buildEvidence reconstruye la evidencia con las mismas reglas que usa el juez:
// primero Semgrep y, si no hay hallazgo, el analizador por expresiones
// regulares del ejercicio.
func buildEvidence(worker *services.SemgrepWorker, analyzer domain.ASTAnalyzer, row pendingRow) []byte {
	if scan, err := worker.ScanCode(row.code, row.language); err == nil && scan != nil && scan.HasViolations {
		if payload, err := json.Marshal(scan); err == nil {
			return payload
		}
	}

	var cfg domain.ExerciseConfig
	if err := json.Unmarshal(row.configRaw, &cfg); err == nil && cfg.Algorithm != nil {
		if ok, msg := analyzer.ValidateCode(row.language, row.code, cfg.Algorithm.ASTRules); !ok {
			if payload, err := json.Marshal(map[string]string{"message": msg}); err == nil {
				return payload
			}
		}
	}
	return nil
}
