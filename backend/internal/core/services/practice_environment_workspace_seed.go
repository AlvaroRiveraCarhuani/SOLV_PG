package services

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"

	"solv-backend/internal/core/domain"
)

// workspaceInitStatusUpdater es una capacidad opcional del repositorio de
// entornos. Persiste solo la máquina de estados de la siembra, sin mezclarla
// con el estado operativo del contenedor.
type workspaceInitStatusUpdater interface {
	UpdateWorkspaceInitStatus(ctx context.Context, id, status string) error
}

// workspaceDependencySource entrega el árbol preparado de una versión. La cola
// de preparación lo implementa; sin ella no hay enlace y el entorno abre igual.
type workspaceDependencySource interface {
	PreparedDependencies(ctx context.Context, tenantID, versionID string) (*domain.WorkspaceDependencyTree, bool, error)
}

// workspaceDependencyEnvSource entrega el entorno que hace visible el almacén
// preparado dentro del aula. Es una capacidad aparte para que una fuente que no
// la implemente siga sirviendo: el entorno abre igual, solo instala al empezar.
type workspaceDependencyEnvSource interface {
	RuntimeEnv(ctx context.Context, tenantID, exerciseID string) ([]string, error)
}

// workspaceDependencyEnvVars resuelve el entorno del perfil para el contenedor
// del alumno. Un fallo no bloquea la apertura: sin las variables el alumno
// instala al empezar, que es el comportamiento anterior a la preparación.
func (s *PracticeEnvironmentService) workspaceDependencyEnvVars(
	ctx context.Context,
	tenantID, exerciseID string,
) []string {
	source, ok := s.dependencyPreparation.(workspaceDependencyEnvSource)
	if !ok {
		return nil
	}
	env, err := source.RuntimeEnv(ctx, tenantID, exerciseID)
	if err != nil {
		log.Printf("aviso: no se pudieron resolver las variables de dependencias del ejercicio %s: %v", exerciseID, err)
		return nil
	}
	return env
}

// lockWorkspaceStart serializa las aperturas concurrentes del mismo entorno
// dentro de este proceso. La clave incluye tenant, persona y práctica; dos
// prácticas distintas no se bloquean entre sí.
func (s *PracticeEnvironmentService) lockWorkspaceStart(tenantID, userID, subjectID, exerciseID string) func() {
	if s == nil {
		return func() {}
	}
	key := strings.Join([]string{
		strings.TrimSpace(tenantID),
		strings.TrimSpace(userID),
		strings.TrimSpace(subjectID),
		strings.TrimSpace(exerciseID),
	}, "|")

	s.workspaceSeedMu.Lock()
	if s.workspaceSeedLocks == nil {
		s.workspaceSeedLocks = make(map[string]*sync.Mutex)
	}
	lock, ok := s.workspaceSeedLocks[key]
	if !ok {
		lock = &sync.Mutex{}
		s.workspaceSeedLocks[key] = lock
	}
	s.workspaceSeedMu.Unlock()

	lock.Lock()
	return lock.Unlock
}

// resolveWorkspaceSeed lee la versión publicada exacta que corresponde al
// ejercicio en este momento. La decisión se toma una sola vez, antes de crear
// el entorno; una publicación posterior no cambia la asignación.
func (s *PracticeEnvironmentService) resolveWorkspaceSeed(ctx context.Context, tenantID string, exercise *domain.Exercise) (*domain.WorkspaceProjectVersion, error) {
	if s == nil || s.workspaceProjects == nil || exercise == nil {
		return nil, nil
	}
	if exercise.EnvironmentType != string(domain.EnvironmentTypeIDEPersistente) {
		return nil, nil
	}
	project, err := s.workspaceProjects.GetProjectByExercise(ctx, tenantID, exercise.ID)
	if err != nil {
		if errors.Is(err, domain.ErrWorkspaceProjectNotFound) {
			return nil, nil
		}
		return nil, fmt.Errorf("failed to resolve workspace project: %w", err)
	}
	if project == nil || project.CurrentPublishedVersionID == nil || strings.TrimSpace(*project.CurrentPublishedVersionID) == "" {
		return nil, nil
	}
	version, err := s.workspaceProjects.GetVersion(ctx, tenantID, *project.CurrentPublishedVersionID)
	if err != nil {
		return nil, fmt.Errorf("%w: no se pudo leer la versión publicada", domain.ErrWorkspaceSeedVersionInvalid)
	}
	if version == nil || version.TenantID != tenantID || version.ProjectID != project.ID || version.ExerciseID != exercise.ID {
		return nil, fmt.Errorf("%w: la versión no pertenece al proyecto del ejercicio", domain.ErrWorkspaceSeedVersionInvalid)
	}
	return version, nil
}

// ensureExistingWorkspaceSeed reanuda solo una inicialización que la base
// identifica como pendiente o fallida. Un entorno ya verificado, legacy o sin
// proyecto no vuelve a sembrarse ni consulta la publicación actual.
func (s *PracticeEnvironmentService) ensureExistingWorkspaceSeed(ctx context.Context, instance *domain.PracticeEnvironment) error {
	if s == nil || instance == nil {
		return nil
	}
	switch instance.WorkspaceSeedMode {
	case "", domain.WorkspaceSeedModeNone:
		return nil
	case domain.WorkspaceSeedModeLegacy:
		return nil
	case domain.WorkspaceSeedModeProject:
	default:
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return fmt.Errorf("%w: modo de siembra desconocido %q", domain.ErrWorkspaceSeedVolumeAmbiguous, instance.WorkspaceSeedMode)
	}

	switch instance.WorkspaceInitStatus {
	case domain.WorkspaceInitStatusSetupDone:
		seed, err := s.loadAssignedWorkspaceSeed(ctx, instance)
		if err != nil {
			return err
		}
		// El estado de la base no es suficiente: un volumen recreado o perdido
		// debe detectarse antes de entregar un IDE vacío. Solo se comprueba el
		// marcador; el contenido puede haber sido modificado por el alumno.
		if verifier, ok := s.docker.(domain.WorkspaceSeedVolumeVerifier); ok {
			if instance.VolumeName() == "" {
				_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
				return fmt.Errorf("%w: el entorno no tiene volumen", domain.ErrWorkspaceSeedVolumeUnavailable)
			}
			if err := verifier.VerifyWorkspaceVolume(ctx, instance.VolumeName(), seed); err != nil {
				status := domain.WorkspaceInitStatusFailed
				if errors.Is(err, domain.ErrWorkspaceSeedVolumeConflict) || errors.Is(err, domain.ErrWorkspaceSeedVolumeAmbiguous) {
					status = domain.WorkspaceInitStatusQuarantined
				}
				_ = s.setWorkspaceInitStatus(ctx, instance, status)
				return err
			}
		}
		return nil
	case domain.WorkspaceInitStatusQuarantined:
		return fmt.Errorf("%w: el entorno requiere revisión", domain.ErrWorkspaceSeedVolumeAmbiguous)
	case domain.WorkspaceInitStatusPending, domain.WorkspaceInitStatusVolumeCreated, domain.WorkspaceInitStatusFailed:
		// Estados transitorios reintentables.
	default:
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return fmt.Errorf("%w: estado de inicialización desconocido %q", domain.ErrWorkspaceSeedVolumeAmbiguous, instance.WorkspaceInitStatus)
	}

	seed, err := s.loadAssignedWorkspaceSeed(ctx, instance)
	if err != nil {
		return err
	}
	if instance.VolumeName() == "" {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return fmt.Errorf("%w: el entorno no tiene volumen", domain.ErrWorkspaceSeedVolumeUnavailable)
	}
	if s.docker == nil {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusFailed)
		return domain.ErrWorkspaceSeedVolumeUnavailable
	}
	if err := s.docker.EnsureVolumeExists(ctx, instance.VolumeName()); err != nil {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusFailed)
		return fmt.Errorf("failed to ensure workspace volume: %w", err)
	}
	return s.seedWorkspaceVolume(ctx, instance, seed)
}

// loadAssignedWorkspaceSeed recupera exclusivamente la versión persistida en el
// entorno. Nunca consulta current_published_version_id, de modo que una
// publicación posterior no cambia lo que recibe un entorno existente.
func (s *PracticeEnvironmentService) loadAssignedWorkspaceSeed(ctx context.Context, instance *domain.PracticeEnvironment) (domain.WorkspaceSeed, error) {
	if instance == nil {
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: entorno ausente", domain.ErrWorkspaceSeedVolumeUnavailable)
	}
	if instance.WorkspaceProjectVersionID == nil || strings.TrimSpace(*instance.WorkspaceProjectVersionID) == "" {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: el entorno no conserva la referencia de versión", domain.ErrWorkspaceSeedVersionInvalid)
	}
	if s.workspaceProjects == nil {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusFailed)
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: no hay repositorio de versiones configurado", domain.ErrWorkspaceSeedVolumeUnavailable)
	}
	version, err := s.workspaceProjects.GetVersion(ctx, instance.TenantID, *instance.WorkspaceProjectVersionID)
	if err != nil || version == nil {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: no se pudo recuperar la versión asignada", domain.ErrWorkspaceSeedVersionInvalid)
	}
	if version.TenantID != instance.TenantID || version.ExerciseID != valueOrEmpty(instance.ExerciseID) {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: la versión asignada no pertenece al entorno", domain.ErrWorkspaceSeedVersionInvalid)
	}
	project, err := s.workspaceProjects.GetProjectByExercise(ctx, instance.TenantID, valueOrEmpty(instance.ExerciseID))
	if err != nil || project == nil || project.ID != version.ProjectID {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: la versión asignada no pertenece al proyecto del ejercicio", domain.ErrWorkspaceSeedVersionInvalid)
	}
	seed, err := s.workspaceSeedForVersion(ctx, version)
	if err != nil {
		// Una versión inmutable con hash o snapshot inválido no se arregla
		// reintentando: requiere revisión y no se escribe nada.
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return domain.WorkspaceSeed{}, err
	}
	return seed, nil
}

// seedWorkspaceVolume delega en la capacidad conservadora del orquestador y
// traduce su resultado a la máquina de estados. Nunca marca setup_done si la
// verificación no terminó.
func (s *PracticeEnvironmentService) seedWorkspaceVolume(ctx context.Context, instance *domain.PracticeEnvironment, seed domain.WorkspaceSeed) error {
	if instance == nil {
		return fmt.Errorf("%w: entorno ausente", domain.ErrWorkspaceSeedVolumeUnavailable)
	}
	store, ok := s.docker.(domain.WorkspaceSeedVolumeStore)
	if !ok {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusFailed)
		return domain.ErrWorkspaceSeedVolumeUnavailable
	}
	if instance.VolumeName() == "" {
		_ = s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusQuarantined)
		return fmt.Errorf("%w: el entorno no tiene volumen", domain.ErrWorkspaceSeedVolumeUnavailable)
	}
	if err := s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusVolumeCreated); err != nil {
		return err
	}
	if err := store.PrepareWorkspaceVolume(ctx, instance.VolumeName(), seed); err != nil {
		status := domain.WorkspaceInitStatusFailed
		if errors.Is(err, domain.ErrWorkspaceSeedVolumeNotEmpty) ||
			errors.Is(err, domain.ErrWorkspaceSeedVolumeConflict) ||
			errors.Is(err, domain.ErrWorkspaceSeedVolumeAmbiguous) ||
			errors.Is(err, domain.ErrWorkspaceSeedVersionInvalid) {
			status = domain.WorkspaceInitStatusQuarantined
		}
		_ = s.setWorkspaceInitStatus(ctx, instance, status)
		return err
	}
	s.linkWorkspaceDependencies(ctx, instance, seed.VersionID)
	if err := s.setWorkspaceInitStatus(ctx, instance, domain.WorkspaceInitStatusSetupDone); err != nil {
		return err
	}
	return nil
}

// linkWorkspaceDependencies copia las dependencias preparadas al volumen que se
// acaba de sembrar. Un fallo no bloquea la apertura: el proyecto está escrito y
// el alumno puede instalar al empezar, que es el comportamiento anterior. El
// enlace es una optimización, no un requisito para abrir el entorno.
func (s *PracticeEnvironmentService) linkWorkspaceDependencies(
	ctx context.Context,
	instance *domain.PracticeEnvironment,
	versionID string,
) {
	if s == nil || s.dependencyPreparation == nil || instance == nil {
		return
	}
	linker, ok := s.docker.(domain.WorkspaceDependencyLinker)
	if !ok || instance.VolumeName() == "" {
		return
	}
	tree, found, err := s.dependencyPreparation.PreparedDependencies(ctx, instance.TenantID, versionID)
	if err != nil {
		log.Printf("aviso: no se pudo resolver el árbol preparado de la versión %s: %v", versionID, err)
		return
	}
	if !found || tree == nil {
		return
	}
	if err := linker.LinkWorkspaceDependencies(ctx, instance.VolumeName(), *tree); err != nil {
		log.Printf("aviso: el volumen %s quedó sin dependencias enlazadas: %v", instance.VolumeName(), err)
	}
}

func (s *PracticeEnvironmentService) setWorkspaceInitStatus(ctx context.Context, instance *domain.PracticeEnvironment, status string) error {
	if instance == nil {
		return fmt.Errorf("%w: entorno ausente", domain.ErrWorkspaceSeedVolumeUnavailable)
	}
	updater, ok := s.repo.(workspaceInitStatusUpdater)
	if !ok {
		return fmt.Errorf("%w: no hay persistencia para el estado de inicialización", domain.ErrWorkspaceSeedVolumeUnavailable)
	}
	if err := updater.UpdateWorkspaceInitStatus(ctx, instance.ID, status); err != nil {
		return err
	}
	instance.WorkspaceInitStatus = status
	return nil
}

// workspaceSeedFromVersion valida y convierte la versión inmutable en archivos.
// La fuente es text_snapshot, nunca exercises.boilerplate ni el borrador actual.
// SetWorkspaceArtifactStore conecta el depósito que entrega el tar.gz de las
// versiones de proyecto grande. Es opcional: sin él solo se siembran versiones
// de texto y un artefacto queda en cuarentena, nunca a medio escribir.
func (s *PracticeEnvironmentService) SetWorkspaceArtifactStore(store domain.WorkspaceProjectArtifactStore) {
	if s != nil {
		s.workspaceArtifacts = store
	}
}

// workspaceSeedForVersion decide la forma de la siembra según la versión. El
// artefacto se descarga completo y se verifica contra su huella antes de tocar
// el volumen: una descarga truncada no siembra nada.
func (s *PracticeEnvironmentService) workspaceSeedForVersion(ctx context.Context, version *domain.WorkspaceProjectVersion) (domain.WorkspaceSeed, error) {
	if version == nil {
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: la versión está vacía", domain.ErrWorkspaceSeedVersionInvalid)
	}
	artifact := version.Artifact()
	if artifact == nil {
		return workspaceSeedFromVersion(version)
	}
	data, err := downloadVerifiedArtifact(ctx, s.workspaceArtifacts, artifact, maxWorkspaceProjectArchiveBytes)
	if err != nil {
		return domain.WorkspaceSeed{}, err
	}
	// `version.TotalBytes` guarda el tamaño del tar.gz comprimido; la extracción
	// valida el árbol expandido. Los números de la semilla salen del archivo real
	// para que esa comparación no rechace una versión válida.
	fileCount, totalBytes, err := inspectWorkspaceProjectArchive(data)
	if err != nil {
		return domain.WorkspaceSeed{}, err
	}
	if version.FileCount > 0 && version.FileCount != fileCount {
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: la cantidad de archivos del artefacto no coincide con la versión", domain.ErrWorkspaceSeedVersionInvalid)
	}
	return domain.WorkspaceSeed{
		VersionID:         version.ID,
		ContentSHA256:     artifact.SHA256,
		Archive:           data,
		ArchiveSHA256:     artifact.SHA256,
		ArchiveFileCount:  fileCount,
		ArchiveTotalBytes: totalBytes,
	}, nil
}

func workspaceSeedFromVersion(version *domain.WorkspaceProjectVersion) (domain.WorkspaceSeed, error) {
	if version == nil || strings.TrimSpace(version.TextSnapshot) == "" {
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: la versión está vacía", domain.ErrWorkspaceSeedVersionInvalid)
	}
	files, ok := domain.ParseProjectSnapshot(version.TextSnapshot, "")
	if !ok || len(files) == 0 {
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: el snapshot no es reconocible", domain.ErrWorkspaceSeedVersionInvalid)
	}
	sum := sha256.Sum256([]byte(version.TextSnapshot))
	hash := hex.EncodeToString(sum[:])
	if strings.TrimSpace(version.ContentSHA256) != "" && !strings.EqualFold(hash, version.ContentSHA256) {
		return domain.WorkspaceSeed{}, fmt.Errorf("%w: el hash de la versión no coincide", domain.ErrWorkspaceSeedVersionInvalid)
	}
	seed := domain.WorkspaceSeed{
		VersionID:     version.ID,
		ContentSHA256: hash,
		Files:         make([]domain.WorkspaceSeedFile, 0, len(files)),
	}
	totalBytes := 0
	for _, file := range files {
		totalBytes += len(file.Content)
		seed.Files = append(seed.Files, domain.WorkspaceSeedFile{Path: file.Path, Content: file.Content})
	}
	// El snapshot es la fuente de verdad y su huella ya se validó. Los
	// contadores son metadatos y las versiones publicadas por código anterior
	// podían diferir en un byte (un salto de línea normalizado al armar el
	// snapshot). Rechazar por eso dejaba la práctica imposible de abrir; se
	// avisa y se siembra el snapshot real.
	if version.FileCount > 0 && version.FileCount != len(files) {
		log.Printf("[WorkspaceSeed] aviso: la versión %s declara %d archivos y el snapshot tiene %d; se usa el snapshot", version.ID, version.FileCount, len(files))
	}
	if version.TotalBytes > 0 && version.TotalBytes != totalBytes {
		log.Printf("[WorkspaceSeed] aviso: la versión %s declara %d bytes y el snapshot suma %d; se usa el snapshot", version.ID, version.TotalBytes, totalBytes)
	}
	return seed, nil
}

func valueOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}
