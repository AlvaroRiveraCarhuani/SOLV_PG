package services

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log/slog"
	"solv-backend/internal/core/domain"
	"solv-backend/internal/infrastructure/logging"
	"solv-backend/internal/infrastructure/metrics"
	"strings"
	"time"
)

func (s *EvaluationService) Evaluate(ctx context.Context, exerciseID string, language string, sourceCodeB64 string, mode ...string) (*domain.EvaluationResult, error) {
	evalStart := time.Now()
	metrics.EvaluatorQueueDepth.Inc()
	defer metrics.EvaluatorQueueDepth.Dec()

	isTestMode := len(mode) > 0 && mode[0] == "test"

	studentID := ""
	if uid, ok := ctx.Value(domain.UserIDKey).(string); ok && uid != "" {
		studentID = uid
	}

	logging.FromContext(ctx).Info("evaluation started",
		slog.String("exercise_id", exerciseID),
		slog.String("student_id", studentID),
		slog.String("language", language),
	)

	// 1. Decodificar Base64
	decodedBytes, err := base64.StdEncoding.DecodeString(sourceCodeB64)
	if err != nil {
		decodedBytes, err = base64.URLEncoding.DecodeString(sourceCodeB64)
		if err != nil {
			return nil, fmt.Errorf("código fuente en Base64 inválido: %w", err)
		}
	}
	sourceCode := string(decodedBytes)

	// 2. Obtener Ejercicio
	exercise, err := s.exerciseRepo.GetByID(ctx, exerciseID)
	if err != nil {
		return nil, fmt.Errorf("ejercicio no encontrado (ID: %s): %w", exerciseID, err)
	}

	tenantID := domain.GetTenantID(ctx)
	if tenantID != "" && exercise.TenantID != "" && exercise.TenantID != tenantID {
		return nil, domain.ErrNotFound
	}

	// El juez solo evalúa ejercicios de su modalidad. Un proyecto de IDE se
	// corrige con rúbrica y su entrega nunca pasa por aquí.
	if exercise.EnvironmentType == string(domain.EnvironmentTypeIDEPersistente) {
		return nil, domain.ErrEvaluationRequiresJudge
	}

	// La fecha límite es inviolable en evaluaciones del juez.
	if exercise.DueDate != nil && time.Now().After(*exercise.DueDate) {
		return nil, domain.ErrExerciseDeadlineExpired
	}

	// Si el ejercicio no admite reentregas y el alumno ya tiene una entrega registrada,
	// se bloquea cualquier ejecución posterior en el juez.
	if s.submissionRepo != nil && studentID != "" && !exercise.AllowsResubmit() {
		existing, err := s.submissionRepo.ListByExerciseAndStudent(ctx, tenantID, exerciseID, studentID)
		if err == nil && len(existing) > 0 {
			return nil, domain.ErrResubmissionNotAllowed
		}
	}

	// 2.5 Verificar si el módulo está bloqueado para el estudiante (fail-closed, salvaguarda de examen)
	if exercise.ModuleID != nil && *exercise.ModuleID != "" && exercise.Purpose != string(domain.ExercisePurposeExam) && s.moduleRepo != nil {
		tenantID := domain.GetTenantID(ctx)
		if studentID != "" {
			isLocked, err := s.moduleRepo.IsModuleLockedForStudent(ctx, tenantID, *exercise.ModuleID, studentID)
			if err == nil && isLocked {
				return nil, domain.ErrModuleLocked
			}
		}
	}

	// 3. Ramificar evaluación según el Tipo de Ejercicio
	var result *domain.EvaluationResult
	var evalErr error
	if exercise.Type == domain.ExerciseTypeDatabase {
		result, evalErr = s.evaluateDatabase(ctx, exercise, sourceCode)
	} else {
		result, evalErr = s.evaluateAlgorithm(ctx, exercise, language, sourceCode, isTestMode)
	}

	evalDuration := time.Since(evalStart)
	if result != nil {
		courseID := ""
		if exercise.SubjectID != nil {
			courseID = *exercise.SubjectID
		}
		verdict := string(result.Verdict)
		if !isTestMode {
			metrics.SubmissionsTotal.WithLabelValues(courseID, language, verdict).Inc()
			metrics.SubmissionDurationSeconds.WithLabelValues(language).Observe(evalDuration.Seconds())
		}

		logging.FromContext(ctx).Info("evaluation finished",
			slog.String("exercise_id", exerciseID),
			slog.String("course_id", courseID),
			slog.String("student_id", studentID),
			slog.String("language", language),
			slog.String("verdict", verdict),
			slog.Int("execution_time_ms", result.ExecutionTimeMS),
			slog.Float64("memory_used_mb", result.MemoryUsedMB),
			slog.Float64("duration_ms", float64(evalDuration.Microseconds())/1000.0),
			slog.Bool("test_mode", isTestMode),
		)

		// El resultado viaja con su recibo firmado: la entrega del juez acepta
		// este veredicto y no el que declare el navegador por su cuenta.
		if !isTestMode {
			if receipt, err := SignEvaluationReceipt(EvaluationReceipt{
				TenantID:        domain.GetTenantID(ctx),
				ExerciseID:      exerciseID,
				StudentID:       studentID,
				Verdict:         verdict,
				ExecutionTimeMS: result.ExecutionTimeMS,
				MemoryUsedMB:    int(result.MemoryUsedMB),
				CodeHash:        HashEvaluatedCode(sourceCode),
				IssuedAt:        time.Now().Unix(),
				ASTResult:       astEvidence(result),
			}); err == nil {
				result.Receipt = receipt
			}
		}
	}

	return result, evalErr
}

// GenerateStudentSeed calcula una semilla pseudoaleatoria de 64 bits determinista por ejercicio y estudiante.
func GenerateStudentSeed(exerciseID, studentID string) int64 {
	h := sha256.Sum256([]byte(exerciseID + ":" + studentID))
	// Conversion deliberada para preservar exactamente el patron de 64 bits de la semilla determinista.
	//nolint:gosec
	return int64(binary.BigEndian.Uint64(h[:8]))
}

// hiddenCaseDetailPlaceholder reemplaza el detalle del comparador en los casos
// de evaluación ocultos: el detalle original incluye la salida esperada y
// permitiría al rol student reconstruirla (GOB-SEGURO-01).
const hiddenCaseDetailPlaceholder = "[CASO DE EVALUACIÓN OCULTO]"

// languageAdmittedByExercise aplica la lista de lenguajes declarada por la
// práctica. Sin lista se admite cualquier lenguaje del entorno; devuelve el
// lenguaje canonizado para que el llamador lo use en el mensaje de rechazo.
func languageAdmittedByExercise(exercise *domain.Exercise, language string) (string, bool) {
	// La misma canonicalización que usa el catálogo del entorno: una entrega
	// con alias (py, node, golang) tiene que caer en la clave guardada.
	canonical := domain.CanonicalJudgeLanguage(language)
	allowed := exercise.Config.AllowedLanguages
	if len(allowed) == 0 {
		return canonical, true
	}
	for _, candidate := range allowed {
		if domain.CanonicalJudgeLanguage(candidate) == canonical {
			return canonical, true
		}
	}
	return canonical, false
}

func (s *EvaluationService) evaluateAlgorithm(ctx context.Context, exercise *domain.Exercise, language string, sourceCode string, isTestMode ...bool) (*domain.EvaluationResult, error) {
	cfg := exercise.Config.Algorithm
	if cfg == nil {
		return nil, fmt.Errorf("configuración de algoritmia faltante para el ejercicio %s", exercise.ID)
	}
	// Un ejercicio sin límite declarado se ejecuta con el valor por defecto de
	// la plataforma. El alumno no lo ve, pero el límite se aplica igual.
	if cfg.TimeLimitMS <= 0 {
		withDefault := *cfg
		withDefault.TimeLimitMS = 1000
		cfg = &withDefault
	}
	// La práctica puede ofrecer solo un subconjunto de los lenguajes del
	// entorno: una entrega fuera de esa lista se rechaza aunque el contenedor
	// sepa compilarla.
	if canonical, admitted := languageAdmittedByExercise(exercise, language); !admitted {
		return nil, fmt.Errorf("%w: %s (la práctica admite: %s)", domain.ErrLanguageNotSupportedByEnvironment, canonical, strings.Join(exercise.Config.AllowedLanguages, ", "))
	}
	if exercise.Template == nil {
		s.attachTemplateSummary(ctx, exercise)
	}
	var tplImage, tplEntrypoint string
	if exercise.Template != nil {
		// Un template de IDE no ejecuta la solución: su imagen arranca el
		// servidor del editor, que no termina nunca y el juez corta por
		// timeout. Solo una plantilla declarada para juez (o para ambos
		// entornos) aporta ejecutor al runner; en el resto manda el perfil de
		// lenguaje.
		target := strings.TrimSpace(exercise.Template.TargetEnvironment)
		judgeTemplate := target == "" || domain.IsJudgeEnvironment(target)
		switch {
		case judgeTemplate && len(exercise.Template.LanguageRunners) > 0:
			// Entorno multilingüe: manda el ejecutor del lenguaje entregado. Su
			// imagen vacía delega en la imagen del catálogo para ese lenguaje.
			runner, ok := exercise.Template.ResolveRunner(language)
			if !ok {
				return nil, fmt.Errorf("%w: %s (disponibles: %s)", domain.ErrLanguageNotSupportedByEnvironment, CanonicalLanguage(language), strings.Join(domain.LanguageRunnerLanguages(exercise.Template.LanguageRunners), ", "))
			}
			tplImage = runner.DockerImage
			tplEntrypoint = runner.Entrypoint
		case judgeTemplate && (exercise.Language == "" || strings.EqualFold(language, exercise.Language)):
			// Entorno de un solo lenguaje: se conserva el contrato anterior.
			tplImage = exercise.Template.DockerImage
			tplEntrypoint = exercise.Template.Entrypoint
		}
	}

	// 0. Frontera ValidateRamAgainstHost para evaluación
	if cfg.MemoryLimitMB > 0 {
		maxAllowed := domain.CalculateHostMaxAllowedRAM(s.getHostTotalRAM(ctx))
		if err := domain.ValidateRamAgainstHost(cfg.MemoryLimitMB, maxAllowed); err != nil {
			return nil, err
		}
	}

	// 1. Filtro AST Estático Rápido (Regex)
	if ok, violationMsg := s.astAnalyzer.ValidateCode(language, sourceCode, cfg.ASTRules); !ok {
		return &domain.EvaluationResult{
			Verdict:         domain.VerdictASTViolation,
			ExecutionTimeMS: 0,
			MemoryUsedMB:    0,
			Message:         violationMsg,
		}, nil
	}

	// 2. Pre-chequeo AST Semántico (Semgrep CLI)
	if s.codeScanner != nil {
		scanRes, err := s.codeScanner.ScanCode(sourceCode, language)
		if err != nil {
			return nil, fmt.Errorf("error en pre-chequeo AST Semgrep: %w", err)
		}
		if scanRes != nil && scanRes.HasViolations {
			msg := "Violación de seguridad AST (Semgrep)"
			if len(scanRes.Violations) > 0 {
				msg = fmt.Sprintf("Violación de seguridad AST (Semgrep): %s (Línea %d)", scanRes.Violations[0].Message, scanRes.Violations[0].Line)
			}
			jsonBytes, _ := json.Marshal(scanRes)
			return &domain.EvaluationResult{
				Verdict:         domain.VerdictASTBlocked,
				ExecutionTimeMS: 0,
				MemoryUsedMB:    0,
				Message:         msg,
				ActualJSON:      string(jsonBytes),
			}, nil
		}
	}

	// 2.5 Pre-chequeo de reglas personalizadas declaradas por el docente
	// (`ast_rules.custom_rules`). Corre después de Semgrep para que la barrera
	// de plataforma conserve su mensaje y su `actual_json` own, y la
	// enumeración visible en la UI sea la que efectivamente bloquea (GOB-SEGURO-02).
	if violation := s.astAnalyzer.ValidateCustomRules(language, sourceCode, cfg.ASTRules); violation != nil {
		payload := map[string]any{
			"rule_id":        violation.RuleID,
			"type":           violation.Type,
			"language":       violation.Language,
			"pattern":        violation.Pattern,
			"target":         violation.Target,
			"line":           violation.Line,
			"message":        violation.Message,
			"has_violations": true,
			"violations":     []domain.CustomRuleViolation{*violation},
		}
		jsonBytes, _ := json.Marshal(payload)
		return &domain.EvaluationResult{
			Verdict:         domain.VerdictASTBlocked,
			ExecutionTimeMS: 0,
			MemoryUsedMB:    0,
			Message: fmt.Sprintf(
				"Violación de regla AST declarada por el docente: %s (patrón '%s', línea %d)",
				violation.Message, violation.Pattern, violation.Line,
			),
			ActualJSON: string(jsonBytes),
		}, nil
	}

	testingMode := len(isTestMode) > 0 && isTestMode[0]

	// 2.6 Generación de casos deterministas por estudiante en exámenes
	testCasesToRun := cfg.TestCases
	var generatedCases []domain.TestCase
	isExamWithSeed := exercise.PerStudentSeed && exercise.Purpose == string(domain.ExercisePurposeExam)
	var seedForSnapshot int64

	if testingMode {
		exampleCases := make([]domain.TestCase, 0)
		for _, tc := range cfg.TestCases {
			if tc.Visibility == domain.TestCaseVisibilityExample || tc.IsSample {
				exampleCases = append(exampleCases, tc)
			}
		}
		if len(exampleCases) == 0 {
			for _, tc := range cfg.TestCases {
				if tc.Visibility == domain.TestCaseVisibilityPublic {
					exampleCases = append(exampleCases, tc)
				}
			}
		}
		if len(exampleCases) == 0 {
			return nil, domain.ErrNoExampleCasesForTesting
		}
		testCasesToRun = exampleCases
	} else if isExamWithSeed {
		studentID := "anonymous"
		if uid, ok := ctx.Value(domain.UserIDKey).(string); ok && uid != "" {
			studentID = uid
		}
		seed := GenerateStudentSeed(exercise.ID, studentID)
		seedForSnapshot = seed

		var inputFormat json.RawMessage
		if len(cfg.InputFormat) > 0 && string(cfg.InputFormat) != "null" {
			inputFormat = cfg.InputFormat
		} else if len(exercise.Config.InputFormat) > 0 && string(exercise.Config.InputFormat) != "null" {
			inputFormat = exercise.Config.InputFormat
		}

		if len(inputFormat) > 0 && s.formatValidator != nil {
			count := len(cfg.TestCases)
			if count <= 0 {
				count = 5
			}
			generatedCases = make([]domain.TestCase, 0, count)
			for i := 0; i < count; i++ {
				caseSeed := seed + int64(i*10007)
				genInput, err := s.formatValidator.GenerateCase(inputFormat, caseSeed)
				if err != nil {
					return nil, fmt.Errorf("error generando caso determinista #%d: %w", i+1, err)
				}

				expectedOut := ""
				if strings.TrimSpace(exercise.ReferenceSolution) != "" {
					refRunConfig := domain.EvaluationRunConfig{
						Language:      exercise.Language,
						SourceCode:    exercise.ReferenceSolution,
						MemoryLimitMB: cfg.MemoryLimitMB,
						TimeLimitMS:   cfg.TimeLimitMS,
						TestCase: domain.TestCase{
							Input: genInput,
						},
						Comparator:  cfg.Comparator,
						DockerImage: tplImage,
						Entrypoint:  tplEntrypoint,
					}
					refRes, refErr := s.runner.RunTestCase(ctx, refRunConfig)
					if refErr == nil {
						expectedOut = refRes.ActualOutput
					}
				}

				tc := domain.TestCase{
					ID:             fmt.Sprintf("gen-%d", i+1),
					ExerciseID:     exercise.ID,
					OrderIndex:     i + 1,
					Input:          genInput,
					ExpectedOutput: expectedOut,
					Visibility:     domain.TestCaseVisibilityHidden,
					Weight:         1.0,
					IsHidden:       true,
				}
				if i < len(cfg.TestCases) {
					tc.Weight = cfg.TestCases[i].Weight
					tc.Visibility = cfg.TestCases[i].Visibility
					tc.IsHidden = (tc.Visibility == domain.TestCaseVisibilityHidden || cfg.TestCases[i].IsHidden)
				}
				generatedCases = append(generatedCases, tc)
			}
			testCasesToRun = generatedCases

			// El snapshot autoritativo se conserva del lado del servidor: el rol
			// student no debe recibir la salida esperada de los casos generados,
			// pero el docente sí necesita verla en la revisión de la entrega.
			s.persistGeneratedCaseSnapshot(ctx, exercise, studentID, seedForSnapshot, generatedCases)
		}
	}

	// 3. Ejecución de casos de prueba: todos los casos sin detención
	// temprana (D-EJ-03, corrige DESVÍO-01). El veredicto global es el
	// primer veredicto distinto de AC; el detalle por caso va en CaseResults.
	var totalExecutionTime time.Duration
	var maxMemoryUsedMB float64
	caseResults := make([]domain.CaseResult, 0, len(testCasesToRun))
	globalVerdict := domain.VerdictAC
	var firstFailed *domain.TestCase
	failCount := 0

	for idx, tc := range testCasesToRun {
		runConfig := domain.EvaluationRunConfig{
			Language:      language,
			SourceCode:    sourceCode,
			MemoryLimitMB: cfg.MemoryLimitMB,
			TimeLimitMS:   cfg.TimeLimitMS,
			TestCase:      tc,
			Comparator:    cfg.Comparator,
			DockerImage:   tplImage,
			Entrypoint:    tplEntrypoint,
		}

		res, err := s.runner.RunTestCase(ctx, runConfig)
		if err != nil {
			return nil, fmt.Errorf("error del motor de ejecución en caso %d: %w", idx+1, err)
		}

		totalExecutionTime += res.ExecutionTime
		caseMsg := ""
		if res.Verdict != domain.VerdictAC {
			failCount++
			hiddenCase := isExamWithSeed || tc.Visibility == domain.TestCaseVisibilityHidden || (tc.Visibility == "" && tc.IsHidden)
			if globalVerdict == domain.VerdictAC {
				globalVerdict = res.Verdict
				failedTC := tc
				if hiddenCase {
					failedTC.Input = "[OCULTO POR EXAMEN]"
					failedTC.ExpectedOutput = "[OCULTO POR EXAMEN]"
				}
				firstFailed = &failedTC
			}
			caseMsg = string(res.Verdict)
			if res.ErrorDetails != "" {
				if hiddenCase {
					// El detalle del comparador incluye la salida esperada del caso;
					// para casos ocultos se omite por completo para que el rol student
					// no pueda reconstruir la respuesta por iteración (GOB-SEGURO-01).
					caseMsg = fmt.Sprintf("%s. Detalle: %s", caseMsg, hiddenCaseDetailPlaceholder)
				} else {
					caseMsg = fmt.Sprintf("%s. Detalle: %s", caseMsg, res.ErrorDetails)
				}
			}
		}
		actualOutput := ""
		if tc.Visibility == domain.TestCaseVisibilityExample || tc.Visibility == domain.TestCaseVisibilityPublic || tc.IsSample {
			actualOutput = res.ActualOutput
		}

		caseResults = append(caseResults, domain.CaseResult{
			Index:        idx,
			Verdict:      res.Verdict,
			DurationMS:   int(res.ExecutionTime.Milliseconds()),
			Message:      caseMsg,
			ActualOutput: actualOutput,
		})

		s.recordRunMetric(ctx, exercise.ID, language, res, idx)
	}

	if globalVerdict != domain.VerdictAC {
		msg := fmt.Sprintf("Fallaron %d de %d casos de prueba", failCount, len(testCasesToRun))
		if testingMode {
			msg = fmt.Sprintf("Fallaron %d de %d casos de ejemplo", failCount, len(testCasesToRun))
		}
		return &domain.EvaluationResult{
			Verdict:         globalVerdict,
			ExecutionTimeMS: int(totalExecutionTime.Milliseconds()),
			MemoryUsedMB:    maxMemoryUsedMB,
			Message:         msg,
			FailedTestCase:  firstFailed,
			CaseResults:     caseResults,
			GeneratedCases:  generatedCases,
		}, nil
	}

	okMsg := "¡Solución Aceptada! Todos los casos de prueba pasaron exitosamente."
	if testingMode {
		okMsg = "Todos los casos de ejemplo pasaron exitosamente."
	}
	return &domain.EvaluationResult{
		Verdict:         domain.VerdictAC,
		ExecutionTimeMS: int(totalExecutionTime.Milliseconds()),
		MemoryUsedMB:    maxMemoryUsedMB,
		Message:         okMsg,
		CaseResults:     caseResults,
		GeneratedCases:  generatedCases,
	}, nil
}

// persistGeneratedCaseSnapshot guarda del lado del servidor los casos
// generados por semilla. Si el registro no está disponible la evaluación
// continúa: el snapshot solo alimenta la revisión docente.
func (s *EvaluationService) persistGeneratedCaseSnapshot(ctx context.Context, exercise *domain.Exercise, studentID string, seed int64, cases []domain.TestCase) {
	if s.snapshotRepo == nil || exercise == nil || studentID == "" || len(cases) == 0 {
		return
	}

	tenantID := domain.GetTenantID(ctx)
	if tenantID == "" {
		tenantID = domain.DefaultTenantID
	}

	if err := s.snapshotRepo.SaveGeneratedCaseSnapshot(ctx, tenantID, exercise.ID, studentID, seed, cases); err != nil {
		logging.FromContext(ctx).Warn("failed to persist generated case snapshot",
			slog.String("exercise_id", exercise.ID),
			slog.String("student_id", studentID),
			slog.String("error", err.Error()),
		)
	}
}

func (s *EvaluationService) recordRunMetric(ctx context.Context, exerciseID, language string, res domain.TestCaseRunResult, caseIdx int) {
	if s.metrics == nil {
		return
	}
	_ = s.metrics.RecordRunMetric(ctx, domain.RunMetric{
		ExerciseID:  exerciseID,
		Language:    CanonicalLanguage(language),
		ImageDigest: res.ImageDigest,
		DurationMS:  int(res.ExecutionTime.Milliseconds()),
		Verdict:     res.Verdict,
		CaseIndex:   caseIdx,
	})
}
