package docker

import (
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
)

// PostgreSQL necesita SIGINT (apagado fast). Con la señal por defecto el stop espera a
// los clientes conectados y termina en SIGKILL, que es lo que se midió en el nodo.
// Un motor que acaba de arrancar no se detiene: el aprovisionamiento puede
// estar en curso desde otra instancia del API y el stop lo deja sin base.
func TestStopWouldInterruptStart(t *testing.T) {
	now := time.Date(2026, 12, 14, 20, 0, 0, 0, time.UTC)
	cases := []struct {
		name  string
		state *container.State
		want  bool
	}{
		{"nada que detener", nil, false},
		{"detenido", &container.State{Running: false}, false},
		{"recién arrancado", &container.State{Running: true, StartedAt: now.Add(-30 * time.Second).Format(time.RFC3339Nano)}, true},
		{"arrancado hace rato", &container.State{Running: true, StartedAt: now.Add(-10 * time.Minute).Format(time.RFC3339Nano)}, false},
	}

	for _, tc := range cases {
		if got := stopWouldInterruptStart(tc.state, now); got != tc.want {
			t.Errorf("%s: stopWouldInterruptStart = %v, esperado %v", tc.name, got, tc.want)
		}
	}
}

func TestManagedSatelliteStopSignal(t *testing.T) {
	cases := map[string]string{
		"postgres": "SIGINT",
		"mysql":    "",
		"mariadb":  "",
		"mongodb":  "",
		"redis":    "",
	}
	for engine, want := range cases {
		if got := managedSatelliteStopSignal(engine); got != want {
			t.Errorf("managedSatelliteStopSignal(%q) = %q, esperado %q", engine, got, want)
		}
	}
}
