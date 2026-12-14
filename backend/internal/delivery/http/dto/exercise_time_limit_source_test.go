package dto

import (
	"testing"

	"solv-backend/internal/core/domain"
)

// La columna exercises.time_limit_ms es la única fuente de verdad del límite.
// config.algorithm.time_limit_ms puede conservar un valor viejo y no debe
// filtrarse al alumno: 0 significa que el docente no declaró límite.
func TestToExercisePublicResponse_TimeLimitFromColumnOnly(t *testing.T) {
	tests := []struct {
		name      string
		column    int
		configOld int
		want      int
	}{
		{name: "config vieja no revive un límite no declarado", column: 0, configOld: 1500, want: 0},
		{name: "la columna manda sobre la config", column: 2000, configOld: 1000, want: 2000},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ex := &domain.Exercise{
				ID:          "ex-1",
				Title:       "Validador",
				TimeLimitMS: tc.column,
				Config: domain.ExerciseConfig{
					Algorithm: &domain.AlgorithmConfig{
						TimeLimitMS:   tc.configOld,
						MemoryLimitMB: 128,
					},
				},
			}

			got := ToExercisePublicResponse(ex)
			if got.TimeLimitMs != tc.want {
				t.Fatalf("time_limit_ms = %d, se esperaba %d (columna %d, config vieja %d)",
					got.TimeLimitMs, tc.want, tc.column, tc.configOld)
			}
			if ex.Config.Algorithm.TimeLimitMS != tc.configOld {
				t.Fatalf("ToExercisePublicResponse no debe mutar la config del ejercicio")
			}
		})
	}
}
