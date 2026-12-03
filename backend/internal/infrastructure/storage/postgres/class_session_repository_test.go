package postgres

import (
	"strings"
	"testing"
)

// TestBoardEnvironmentStatuses_CountsFrozen valida que el tablero docente siga
// contando los entornos congelados. Sin 'frozen' en el filtro, cerrar un examen
// dejaba al alumno sin estado de entorno y el contador de «solo lectura» moría
// en cero aunque hubiera entornos en ese estado.
func TestBoardEnvironmentStatuses_CountsFrozen(t *testing.T) {
	for _, status := range []string{"running", "active", "pending", "frozen"} {
		if !strings.Contains(boardEnvironmentStatuses, "'"+status+"'") {
			t.Errorf("%q debía contar como entorno del tablero: %s", status, boardEnvironmentStatuses)
		}
	}
}
