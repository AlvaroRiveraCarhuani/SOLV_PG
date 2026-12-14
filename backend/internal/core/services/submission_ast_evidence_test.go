package services_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"solv-backend/internal/core/domain"
	"solv-backend/internal/core/services"
)

const pythonSubprocessEvidence = `{"violations":[{"rule_id":"solv-python-forbidden-import-subprocess","message":"No se permite importar el módulo 'subprocess' por motivos de seguridad","line":1}],"has_violations":true}`

// receiptWithAST firma un recibo con la evidencia del bloqueo, tal como la
// emite la evaluación cuando el veredicto lo escribe el análisis estático.
func receiptWithAST(t *testing.T, tenantID, exerciseID, studentID, verdict, code, ast string) string {
	t.Helper()
	token, err := services.SignEvaluationReceipt(services.EvaluationReceipt{
		TenantID:        tenantID,
		ExerciseID:      exerciseID,
		StudentID:       studentID,
		Verdict:         verdict,
		ExecutionTimeMS: 0,
		MemoryUsedMB:    0,
		CodeHash:        services.HashEvaluatedCode(code),
		IssuedAt:        time.Now().Unix(),
		ASTResult:       json.RawMessage(ast),
	})
	if err != nil {
		t.Fatalf("no se pudo firmar el recibo: %v", err)
	}
	return token
}

func newJudgeSubmissionService() (*services.SubmissionService, *fakeSubmissionRepo) {
	repo := &fakeSubmissionRepo{stored: map[string]*domain.Submission{}}
	svc := services.NewSubmissionService(repo)
	svc.SetExerciseRepository(&mockExerciseRepo{exercises: map[string]*domain.Exercise{
		"ex-judge": {ID: "ex-judge", EnvironmentType: string(domain.EnvironmentTypeJuezEfimero)},
	}})
	return svc, repo
}

// La evidencia del bloqueo viaja firmada en el recibo: la entrega la guarda
// tal cual, para que el detalle explique la regla sin volver a analizar.
func TestCreateSubmission_PersistsASTEvidenceFromReceipt(t *testing.T) {
	svc, repo := newJudgeSubmissionService()
	code := "import subprocess\nprint(1)"
	receipt := receiptWithAST(t, "tenant-1", "ex-judge", "student-1", string(domain.VerdictASTBlocked), code, pythonSubprocessEvidence)

	_, err := svc.CreateSubmission(context.Background(), "tenant-1", services.CreateSubmissionDTO{
		ExerciseID:        "ex-judge",
		StudentID:         "student-1",
		Code:              code,
		ASTResult:         json.RawMessage(`{"rule_id":"falso"}`),
		EvaluationReceipt: receipt,
	})
	if err != nil {
		t.Fatalf("la entrega bloqueada debe registrarse: %v", err)
	}
	if repo.created == nil {
		t.Fatal("la entrega debe persistirse")
	}

	stored := string(repo.created.ASTResult)
	if !strings.Contains(stored, "solv-python-forbidden-import-subprocess") {
		t.Fatalf("la evidencia del recibo debe persistirse, obtenido %s", stored)
	}
	if strings.Contains(stored, "falso") {
		t.Fatalf("el payload del navegador no puede reemplazar la evidencia: %s", stored)
	}
}

// Un veredicto que no es bloqueo no escribe evidencia aunque el recibo traiga
// algún dato: la columna queda en un objeto vacío.
func TestCreateSubmission_WithoutBlockKeepsEmptyASTResult(t *testing.T) {
	svc, repo := newJudgeSubmissionService()
	code := "print(1)"
	receipt := receiptWithAST(t, "tenant-1", "ex-judge", "student-1", "AC", code, pythonSubprocessEvidence)

	if _, err := svc.CreateSubmission(context.Background(), "tenant-1", services.CreateSubmissionDTO{
		ExerciseID:        "ex-judge",
		StudentID:         "student-1",
		Code:              code,
		EvaluationReceipt: receipt,
	}); err != nil {
		t.Fatalf("la entrega válida debe registrarse: %v", err)
	}
	if repo.created == nil {
		t.Fatal("la entrega debe persistirse")
	}
	if got := strings.TrimSpace(string(repo.created.ASTResult)); got != "{}" {
		t.Fatalf("una entrega sin bloqueo no escribe evidencia, obtenido %s", got)
	}
}
