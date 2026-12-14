package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
	"solv-backend/internal/core/domain"
)

type PostgresExerciseRepository struct {
	db *sqlx.DB
}

func NewPostgresExerciseRepository(db *sqlx.DB) domain.ExerciseRepository {
	return &PostgresExerciseRepository{db: db}
}

func (r *PostgresExerciseRepository) GetByID(ctx context.Context, id string) (*domain.Exercise, error) {
	tenantID := domain.GetTenantID(ctx)
	return r.GetByIDAndTenant(ctx, id, tenantID)
}

func (r *PostgresExerciseRepository) GetByIDAndTenant(ctx context.Context, id, tenantID string) (*domain.Exercise, error) {
	var query string
	var args []interface{}
	if tenantID != "" {
		query = `
			SELECT id, subject_id, title, COALESCE(description, '') AS description, type, COALESCE(environment_type, 'JUEZ_EFIMERO') AS environment_type,
			       template_id, difficulty, 
			       COALESCE(tags, '{}') AS tags,
			       COALESCE(purpose, 'class') AS purpose,
			       COALESCE(per_student_seed, false) AS per_student_seed,
			       due_date, 
			       COALESCE(boilerplate, '') AS boilerplate, 
			       COALESCE(status, 'draft') AS status, 
			       COALESCE(language, 'python') AS language, 
			       COALESCE(time_limit_ms, 1000) AS time_limit_ms, 
			       COALESCE(memory_limit_mb, 128) AS memory_limit_mb, 
		       COALESCE(exam_network, 'none') AS exam_network, COALESCE(exam_network_reason, '') AS exam_network_reason, COALESCE(exam_offline_status, '') AS exam_offline_status, COALESCE(exam_offline_output, '') AS exam_offline_output, exam_offline_checked_at, 
			       COALESCE(reference_solution, '') AS reference_solution,
			       COALESCE(stale, false) AS stale,
			       last_valid_dry_run_at, expected_complexity,
			       config, tenant_id, created_at, environment_snapshot
			FROM exercises
			WHERE id = $1 AND tenant_id = $2
		`
		args = []interface{}{id, tenantID}
	} else {
		query = `
			SELECT id, subject_id, title, COALESCE(description, '') AS description, type, COALESCE(environment_type, 'JUEZ_EFIMERO') AS environment_type,
			       template_id, difficulty, 
			       COALESCE(tags, '{}') AS tags,
			       COALESCE(purpose, 'class') AS purpose,
			       COALESCE(per_student_seed, false) AS per_student_seed,
			       due_date, 
			       COALESCE(boilerplate, '') AS boilerplate, 
			       COALESCE(status, 'draft') AS status, 
			       COALESCE(language, 'python') AS language, 
			       COALESCE(time_limit_ms, 1000) AS time_limit_ms, 
			       COALESCE(memory_limit_mb, 128) AS memory_limit_mb, 
		       COALESCE(exam_network, 'none') AS exam_network, COALESCE(exam_network_reason, '') AS exam_network_reason, COALESCE(exam_offline_status, '') AS exam_offline_status, COALESCE(exam_offline_output, '') AS exam_offline_output, exam_offline_checked_at, 
			       COALESCE(reference_solution, '') AS reference_solution,
			       COALESCE(stale, false) AS stale,
			       last_valid_dry_run_at, expected_complexity,
			       config, tenant_id, created_at, environment_snapshot
			FROM exercises
			WHERE id = $1
		`
		args = []interface{}{id}
	}
	var exercise domain.Exercise
	err := r.db.GetContext(ctx, &exercise, query, args...)
	if err != nil {
		return nil, fmt.Errorf("failed to get exercise by id %s: %w", id, err)
	}
	if len(exercise.EnvironmentSnapshotJSON) > 0 {
		var snapshot domain.EnvironmentSnapshot
		if err := json.Unmarshal(exercise.EnvironmentSnapshotJSON, &snapshot); err == nil {
			exercise.EnvironmentSnapshot = &snapshot
		}
	}

	// Cargar casos de prueba desde exercise_test_cases con aislamiento tenant
	var testCases []domain.TestCase
	if tenantID != "" {
		tcQuery := `
			SELECT tc.id, tc.exercise_id, tc.order_index, tc.input, tc.expected_output, tc.visibility, tc.weight, tc.created_at
			FROM exercise_test_cases tc
			JOIN exercises e ON e.id = tc.exercise_id
			WHERE tc.exercise_id = $1 AND e.tenant_id = $2
			ORDER BY tc.order_index ASC
		`
		_ = r.db.SelectContext(ctx, &testCases, tcQuery, id, tenantID)
	} else {
		tcQuery := `
			SELECT id, exercise_id, order_index, input, expected_output, visibility, weight, created_at
			FROM exercise_test_cases
			WHERE exercise_id = $1
			ORDER BY order_index ASC
		`
		_ = r.db.SelectContext(ctx, &testCases, tcQuery, id)
	}

	// La columna time_limit_ms es la única fuente de verdad del límite. El
	// config persistido puede traer un valor viejo y el runner lee
	// config.algorithm.time_limit_ms, así que se sincroniza en cada lectura.
	if exercise.Config.Algorithm != nil {
		exercise.Config.Algorithm.TimeLimitMS = exercise.TimeLimitMS
	}

	if len(testCases) > 0 {
		for i := range testCases {
			testCases[i].Normalize()
		}
		if exercise.Config.Algorithm == nil {
			exercise.Config.Algorithm = &domain.AlgorithmConfig{
				TimeLimitMS:   exercise.TimeLimitMS,
				MemoryLimitMB: exercise.MemoryLimitMB,
			}
		}
		exercise.Config.Algorithm.TestCases = testCases
	}

	r.loadDBInitScript(ctx, &exercise)

	return &exercise, nil
}

// loadDBInitScript reconstruye el script de inicialización desde su tabla. El config
// persistido ya no lo contiene (ADR-073), así que la lectura por id es el punto donde el
// ejercicio vuelve a estar completo para el editor docente y para el arranque del
// laboratorio. Se mantiene el espejo histórico config.database.init_script para no
// romper a los consumidores que todavía lo consultan.
func (r *PostgresExerciseRepository) loadDBInitScript(ctx context.Context, exercise *domain.Exercise) {
	if exercise == nil {
		return
	}
	var content string
	if err := r.db.GetContext(ctx, &content, `SELECT content FROM exercise_db_init_scripts WHERE exercise_id = $1`, exercise.ID); err != nil {
		return
	}
	if strings.TrimSpace(content) == "" {
		return
	}
	if exercise.Config.IDE == nil {
		exercise.Config.IDE = &domain.IDEConfig{}
	}
	exercise.Config.IDE.DBInitScript = content
	if exercise.Config.Database != nil {
		exercise.Config.Database.InitScript = content
	}
}

// saveDBInitScript persiste el script de inicialización en su propia tabla. Un script
// vacío elimina la fila: el docente puede volver a dejar la práctica sin inicialización
// sin que quede el contenido anterior.
func (r *PostgresExerciseRepository) saveDBInitScript(ctx context.Context, tx *sqlx.Tx, exercise *domain.Exercise) error {
	script := ""
	if exercise.Config.IDE != nil {
		script = strings.TrimSpace(exercise.Config.IDE.DBInitScript)
	}
	if script == "" {
		if _, err := tx.ExecContext(ctx, `DELETE FROM exercise_db_init_scripts WHERE exercise_id = $1`, exercise.ID); err != nil {
			return fmt.Errorf("failed to clear db_init_script for %s: %w", exercise.ID, err)
		}
		return nil
	}

	_, err := tx.ExecContext(ctx, `
		INSERT INTO exercise_db_init_scripts (exercise_id, content, byte_size)
		VALUES ($1, $2, $3)
		ON CONFLICT (exercise_id) DO UPDATE
		SET content = EXCLUDED.content, byte_size = EXCLUDED.byte_size, updated_at = NOW()
	`, exercise.ID, script, len(script))
	if err != nil {
		return fmt.Errorf("failed to save db_init_script for %s: %w", exercise.ID, err)
	}
	return nil
}

func (r *PostgresExerciseRepository) Create(ctx context.Context, exercise *domain.Exercise) error {
	tenantID := domain.GetTenantID(ctx)
	if exercise.TenantID == "" {
		exercise.TenantID = tenantID
	}
	if exercise.Status == "" {
		exercise.Status = "draft"
	}
	if exercise.Language == "" {
		exercise.Language = "python"
	}
	// Un 0 es "sin límite declarado": se guarda tal cual para que el alumno
	// solo vea el límite cuando el docente lo declaró. El runner aplica
	// 1000 ms cuando falta.
	if exercise.MemoryLimitMB == 0 {
		exercise.MemoryLimitMB = 128
	}
	if exercise.Purpose == "" {
		exercise.Purpose = string(domain.ExercisePurposeClass)
	}
	if exercise.Tags == nil {
		exercise.Tags = pq.StringArray{}
	}

	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if exercise.EnvironmentType == "" {
		exercise.EnvironmentType = string(domain.EnvironmentTypeJuezEfimero)
	}

	query := `
		INSERT INTO exercises (
			id, subject_id, title, description, type, environment_type, template_id, difficulty, tags, purpose, per_student_seed,
			due_date, boilerplate, status, language, time_limit_ms, memory_limit_mb,
			exam_network, exam_network_reason,
			reference_solution, stale, expected_complexity, config, tenant_id
		)
		VALUES (
			:id, :subject_id, :title, :description, :type, :environment_type, CAST(NULLIF(:template_id, '') AS uuid), :difficulty, :tags, :purpose, :per_student_seed,
			:due_date, :boilerplate, :status, :language, :time_limit_ms, :memory_limit_mb,
			:exam_network, :exam_network_reason,
			:reference_solution, :stale, :expected_complexity, :config, :tenant_id
		)
	`
	_, err = tx.NamedExecContext(ctx, query, exercise)
	if err != nil {
		return fmt.Errorf("failed to create exercise: %w", err)
	}

	if err := r.saveDBInitScript(ctx, tx, exercise); err != nil {
		return err
	}

	if exercise.Config.Algorithm != nil && len(exercise.Config.Algorithm.TestCases) > 0 {
		for idx, tc := range exercise.Config.Algorithm.TestCases {
			tc.Normalize()
			if err := tc.Validate(); err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, `
				INSERT INTO exercise_test_cases (
					exercise_id, order_index, input, expected_output, visibility, weight
				) VALUES ($1, $2, $3, $4, $5, $6)
			`, exercise.ID, idx, tc.Input, tc.ExpectedOutput, string(tc.Visibility), tc.Weight)
			if err != nil {
				return fmt.Errorf("failed to insert test case %d: %w", idx, err)
			}
		}
	}

	return tx.Commit()
}

func (r *PostgresExerciseRepository) Update(ctx context.Context, exercise *domain.Exercise) error {
	tenantID := domain.GetTenantID(ctx)
	if exercise.TenantID == "" {
		exercise.TenantID = tenantID
	}
	if exercise.Purpose == "" {
		exercise.Purpose = string(domain.ExercisePurposeClass)
	}
	if exercise.Tags == nil {
		exercise.Tags = pq.StringArray{}
	}
	if exercise.EnvironmentType == "" {
		exercise.EnvironmentType = string(domain.EnvironmentTypeJuezEfimero)
	}

	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	query := `
		UPDATE exercises
		SET title = :title,
		    description = :description,
		    subject_id = :subject_id,
		    type = :type,
		    environment_type = :environment_type,
		    template_id = CAST(NULLIF(:template_id, '') AS uuid),
		    difficulty = :difficulty,
		    tags = :tags,
		    purpose = :purpose,
		    per_student_seed = :per_student_seed,
		    due_date = :due_date,
		    boilerplate = :boilerplate,
		    language = :language,
		    time_limit_ms = :time_limit_ms,
		    memory_limit_mb = :memory_limit_mb,
		    exam_network = :exam_network,
		    exam_network_reason = :exam_network_reason,
		    reference_solution = :reference_solution,
		    stale = :stale,
		    expected_complexity = :expected_complexity,
		    config = :config
		WHERE id = :id AND tenant_id = :tenant_id
	`
	res, err := tx.NamedExecContext(ctx, query, exercise)
	if err != nil {
		return fmt.Errorf("failed to update exercise %s: %w", exercise.ID, err)
	}
	rows, _ := res.RowsAffected()
	if rows == 0 {
		return fmt.Errorf("exercise %s not found in tenant", exercise.ID)
	}

	if err := r.saveDBInitScript(ctx, tx, exercise); err != nil {
		return err
	}

	if exercise.Config.Algorithm != nil && len(exercise.Config.Algorithm.TestCases) > 0 {
		_, err = tx.ExecContext(ctx, `DELETE FROM exercise_test_cases WHERE exercise_id = $1`, exercise.ID)
		if err != nil {
			return fmt.Errorf("failed to delete old test cases for %s: %w", exercise.ID, err)
		}
		for idx, tc := range exercise.Config.Algorithm.TestCases {
			tc.Normalize()
			if err := tc.Validate(); err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, `
				INSERT INTO exercise_test_cases (
					exercise_id, order_index, input, expected_output, visibility, weight
				) VALUES ($1, $2, $3, $4, $5, $6)
			`, exercise.ID, idx, tc.Input, tc.ExpectedOutput, string(tc.Visibility), tc.Weight)
			if err != nil {
				return fmt.Errorf("failed to insert test case %d: %w", idx, err)
			}
		}
	}

	return tx.Commit()
}

// RecordExamOfflineVerification guarda el resultado de la verificación sin red.
// Es una sentencia propia: editar el ejercicio no borra el último resultado y
// publicar no necesita reescribir el resto de la fila.
func (r *PostgresExerciseRepository) RecordExamOfflineVerification(ctx context.Context, exerciseID, tenantID, status, output string) error {
	query := `UPDATE exercises SET exam_offline_status = $1, exam_offline_output = $2, exam_offline_checked_at = NOW() WHERE id = $3 AND tenant_id = $4`
	res, err := r.db.ExecContext(ctx, query, status, output, exerciseID, tenantID)
	if err != nil {
		return fmt.Errorf("failed to record exam offline verification for exercise %s: %w", exerciseID, err)
	}
	rows, _ := res.RowsAffected()
	if rows == 0 {
		return fmt.Errorf("exercise %s not found in tenant", exerciseID)
	}
	return nil
}

func (r *PostgresExerciseRepository) UpdateStatus(ctx context.Context, id, tenantID, status string) error {
	query := `UPDATE exercises SET status = $1 WHERE id = $2 AND tenant_id = $3`
	res, err := r.db.ExecContext(ctx, query, status, id, tenantID)
	if err != nil {
		return fmt.Errorf("failed to update status for exercise %s: %w", id, err)
	}
	rows, _ := res.RowsAffected()
	if rows == 0 {
		return fmt.Errorf("exercise %s not found in tenant", id)
	}
	return nil
}

// UpdateStatusWithEnvironmentSnapshot publica el ejercicio y persiste el pin
// del entorno en la misma sentencia. Un snapshot nil limpia el pin anterior:
// una publicación sin plantilla no debe conservar una decisión vieja.
func (r *PostgresExerciseRepository) UpdateStatusWithEnvironmentSnapshot(ctx context.Context, id, tenantID, status string, snapshot *domain.EnvironmentSnapshot) error {
	var payload []byte
	if snapshot != nil {
		encoded, err := json.Marshal(snapshot)
		if err != nil {
			return fmt.Errorf("failed to encode environment snapshot for exercise %s: %w", id, err)
		}
		payload = encoded
	}
	query := `UPDATE exercises SET status = $1, environment_snapshot = $2 WHERE id = $3 AND tenant_id = $4`
	res, err := r.db.ExecContext(ctx, query, status, payload, id, tenantID)
	if err != nil {
		return fmt.Errorf("failed to update status for exercise %s: %w", id, err)
	}
	rows, _ := res.RowsAffected()
	if rows == 0 {
		return fmt.Errorf("exercise %s not found in tenant", id)
	}
	return nil
}

func (r *PostgresExerciseRepository) UpdateConfig(ctx context.Context, id, tenantID string, config domain.ExerciseConfig) error {
	query := `UPDATE exercises SET config = $1, stale = TRUE WHERE id = $2 AND tenant_id = $3`
	res, err := r.db.ExecContext(ctx, query, config, id, tenantID)
	if err != nil {
		return fmt.Errorf("failed to update config for exercise %s: %w", id, err)
	}
	rows, _ := res.RowsAffected()
	if rows == 0 {
		return fmt.Errorf("exercise %s not found in tenant", id)
	}
	return nil
}

func (r *PostgresExerciseRepository) UpdateExpectedJSON(ctx context.Context, id string, expectedJSON string) error {
	tenantID := domain.GetTenantID(ctx)
	query := `
		UPDATE exercises
		SET config = jsonb_set(config, '{database,expected_json}', to_jsonb($2::text))
		WHERE id = $1 AND tenant_id = $3
	`
	_, err := r.db.ExecContext(ctx, query, id, expectedJSON, tenantID)
	if err != nil {
		return fmt.Errorf("failed to update expected_json for exercise %s: %w", id, err)
	}
	return nil
}

func (r *PostgresExerciseRepository) MarkExerciseStale(ctx context.Context, exerciseID, tenantID string, stale bool) error {
	query := `UPDATE exercises SET stale = $1 WHERE id = $2 AND tenant_id = $3`
	_, err := r.db.ExecContext(ctx, query, stale, exerciseID, tenantID)
	if err != nil {
		return fmt.Errorf("failed to mark exercise stale: %w", err)
	}
	return nil
}

func (r *PostgresExerciseRepository) UpdateExerciseLastValidDryRun(ctx context.Context, exerciseID, tenantID string, dryRunAt time.Time) error {
	query := `UPDATE exercises SET stale = FALSE, last_valid_dry_run_at = $1 WHERE id = $2 AND tenant_id = $3`
	_, err := r.db.ExecContext(ctx, query, dryRunAt, exerciseID, tenantID)
	if err != nil {
		return fmt.Errorf("failed to update last valid dry run for exercise: %w", err)
	}
	return nil
}
