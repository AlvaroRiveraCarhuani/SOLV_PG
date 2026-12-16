import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subscription, forkJoin, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import {
  LucideAlertTriangle,
  LucideArrowLeft,
  LucideCheckCircle,
  LucideChevronDown,
  LucideClock,
  LucideDatabase,
  LucideEdit3,
  LucideFileText,
  LucideLaptop,
  LucideLayers,
  LucideLoader2,
  LucideRotateCcw,
  LucideShieldAlert,
  LucideSparkles,
  LucideTerminal
} from '@lucide/angular';
import { marked } from 'marked';
import katex from 'katex';

import { ContextHelpService } from '@shared/help/context-help.service';
import { ProductTourService } from '@shared/help/product-tour.service';
import { InteractiveTutorialService } from '@shared/help/interactive-tutorial.service';
import {
  buildPracticeDetailTour,
  buildPracticeDetailTutorial
} from './practice-detail-help.definitions';
import { isTreeBlock, renderTreeBlock } from '@shared/utils/markdown-tree.utils';

import { TeacherCourseService } from '../../services/teacher-course.service';
import { PracticeIDESession, TeacherEnvironmentService } from '../../services/teacher-environment.service';
import { PracticeEnvTestService } from '../../services/practice-env-test.service';
import { PracticeEnvTestJob, StudentPracticeDatabase } from '../../models/practice-env-test.models';
import { ExerciseDetailDTO, TeacherLabStats, TestCaseDTO } from '../../models/teacher.models';
import type { RubricDTO } from '../../exercise-editor/exercise-editor.store';
import { DateTextPipe } from '@shared/pipes/date-text.pipe';
import { MachineDataDirective } from '@shared/directives/machine-data.directive';
import { DismissibleDirective } from '@shared/directives/dismissible.directive';
import { SkeletonLoaderComponent } from '@shared/components/skeleton/skeleton-loader.component';
import { CodeEditorComponent } from '@shared/components/code-editor/code-editor.component';
import { TechLogoComponent } from '@features/admin/templates/components/tech-logo/tech-logo.component';
import {
  inferTemplateTechnologies,
  type ResolvableStackConfig
} from '@features/admin/templates/template-tech-detector.utils';
import { FuzzingModalComponent } from '../../evaluations/fuzzing-modal/fuzzing-modal.component';
import { ConfirmModalComponent } from '@shared/components/confirm-modal/confirm-modal.component';

interface ApiResponse<T> {
  data: T;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMarkdownWithKatex(raw: string): string {
  if (!raw.trim()) {
    return '';
  }

  let processed = raw.replace(/\$\$([\s\S]+?)\$\$/g, (_, math) => {
    try {
      return `<div class="katex-block-wrapper">${katex.renderToString(math.trim(), { displayMode: true, throwOnError: false, output: 'mathml' })}</div>`;
    } catch {
      return `<pre class="katex-error">${math}</pre>`;
    }
  });

  processed = processed.replace(/\$([^$\n]+?)\$/g, (_, math) => {
    try {
      return katex.renderToString(math.trim(), { displayMode: false, throwOnError: false, output: 'mathml' });
    } catch {
      return `<code>${math}</code>`;
    }
  });

  const renderer = new marked.Renderer();
  renderer.code = ({ text, lang }) => {
    if (isTreeBlock(text)) {
      return renderTreeBlock(text);
    }
    const language = (lang ?? '').trim().toLowerCase();
    const languageClass = language ? ` class="language-${escapeHtml(language)}"` : '';
    return `<pre><code${languageClass}>${escapeHtml(text)}</code></pre>`;
  };

  try {
    return marked.parse(processed, { renderer, async: false }) as string;
  } catch {
    return `<pre>${raw}</pre>`;
  }
}

/**
 * Detalle de una práctica. El mismo documento sirve a las dos modalidades:
 * el juez automático muestra sus casos y el IDE persistente su plantilla y su
 * rúbrica. Todo sale del ejercicio y de las métricas que ya expone la materia.
 */
import { EnvironmentLabelPipe } from '@shared/pipes/environment-label.pipe';
import { environmentBadge } from '@shared/constants/environment-types.constants';

@Component({
  selector: 'practice-detail',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    DateTextPipe,
    MachineDataDirective,
    DismissibleDirective,
    SkeletonLoaderComponent,
    CodeEditorComponent,
    TechLogoComponent,
    LucideAlertTriangle,
    LucideArrowLeft,
    LucideCheckCircle,
    LucideChevronDown,
    LucideClock,
    LucideDatabase,
    LucideEdit3,
    LucideFileText,
    LucideLaptop,
    LucideLayers,
    LucideLoader2,
    LucideRotateCcw,
    LucideShieldAlert,
    LucideSparkles,
    LucideTerminal,
    FuzzingModalComponent,
    ConfirmModalComponent
  ],
  templateUrl: './practice-detail.component.html',
  styleUrl: './practice-detail.component.scss'
})
export class PracticeDetailComponent implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);
  private courseService = inject(TeacherCourseService);
  private practiceEnvTest = inject(PracticeEnvTestService);
  private environment = inject(TeacherEnvironmentService);
  private help = inject(ContextHelpService);
  private tourService = inject(ProductTourService);
  private tutorialService = inject(InteractiveTutorialService);
  private sanitizer = inject(DomSanitizer);
  private http = inject(HttpClient);
  private envTestPoll?: Subscription;
  private databasesSub?: Subscription;

  courseId = signal<string>('');
  exercise = signal<ExerciseDetailDTO | null>(null);
  labStats = signal<TeacherLabStats | null>(null);
  rubric = signal<RubricDTO | null>(null);
  isLoading = signal<boolean>(true);
  loadError = signal<string | null>(null);
  selectedCaseIndex = signal<number>(0);
  selectedFuzzExercise = signal<{ id: string; title: string } | null>(null);
  envTestJob = signal<PracticeEnvTestJob | null>(null);
  isEnvTestRunning = signal<boolean>(false);
  envTestError = signal<string | null>(null);
  isOpeningIde = signal<boolean>(false);
  ideError = signal<string | null>(null);
  /** Cuota del último entorno abierto por el docente, tal como la concedió el host. */
  ideQuota = signal<Pick<PracticeIDESession, 'memory_limit_mb' | 'memory_profile_mb' | 'cpu_millis'> | null>(null);
  studentDatabases = signal<StudentPracticeDatabase[]>([]);
  isLoadingDatabases = signal<boolean>(false);
  databasesError = signal<string | null>(null);
  pendingDatabaseReset = signal<StudentPracticeDatabase | null>(null);
  resettingStudentId = signal<string | null>(null);
  databaseMessage = signal<string | null>(null);
  isUnpublishing = signal<boolean>(false);
  showUnpublishModal = signal<boolean>(false);
  unpublishError = signal<string | null>(null);

  /** Menú desplegable de más opciones */
  showMoreActions = signal<boolean>(false);

  /** Secciones desplegables */
  isDescriptionExpanded = signal<boolean>(true);
  isDatabasesExpanded = signal<boolean>(false);
  isTestCasesExpanded = signal<boolean>(true);
  isRubricExpanded = signal<boolean>(true);

  /** Presentación neutra para un valor que no corresponde a una modalidad conocida. */
  envBadge = computed(() => environmentBadge(this.exercise()?.environment_type));
  isIde = computed(() => this.envBadge().variant === 'ide');
  isJudge = computed(() => this.envBadge().variant === 'judge');
  isEvalExpanded = computed(() => (this.isIde() ? this.isRubricExpanded() : this.isTestCasesExpanded()));

  testCases = computed<TestCaseDTO[]>(() => {
    const exercise = this.exercise();
    return exercise?.test_cases ?? exercise?.config?.algorithm?.test_cases ?? [];
  });

  activeCase = computed<TestCaseDTO | null>(
    () => this.testCases()[this.selectedCaseIndex()] ?? null
  );

  casesTotalPoints = computed(() =>
    this.testCases().reduce((total, testCase) => total + (testCase.weight ?? 0), 0)
  );

  rubricTotal = computed(() =>
    (this.rubric()?.criteria ?? []).reduce((total, criterion) => total + (criterion.weight ?? 0), 0)
  );

  templateName = computed(() => this.exercise()?.template?.name ?? null);
  dockerImage = computed(() => this.exercise()?.template?.docker_image ?? null);
  dbEngine = computed(() => this.exercise()?.config?.database?.engine ?? null);
  hasDatabase = computed(() => {
    const config = this.exercise()?.config;
    return Boolean(
      config?.database?.engine ||
        config?.database?.init_script ||
        config?.ide?.db_init_script
    );
  });
  allowResubmit = computed<boolean | null>(
    () => this.exercise()?.config?.ide?.allow_resubmit ?? null
  );
  hasDbInitScript = computed(() => {
    const config = this.exercise()?.config;
    return Boolean(config?.database?.init_script || config?.ide?.db_init_script);
  });
  hasLimits = computed(() => {
    if (this.isIde()) {
      return false;
    }
    const exercise = this.exercise();
    return Boolean(exercise?.time_limit_ms || exercise?.memory_limit_mb);
  });
  language = computed(
    () => this.exercise()?.language ?? this.exercise()?.template?.language ?? null
  );
  templateTechnologies = computed(() => {
    const exercise = this.exercise();
    const template = exercise?.template;
    return inferTemplateTechnologies({
      name: [template?.name, exercise?.title].filter(Boolean).join(' '),
      docker_image: template?.docker_image,
      description: template?.description,
      stack_config: (template?.stack_config as ResolvableStackConfig | null | undefined) ?? null
    });
  });
  renderedDescription = computed<SafeHtml>(() => {
    const description = this.exercise()?.description ?? '';
    return description.trim()
      ? this.sanitizer.bypassSecurityTrustHtml(renderMarkdownWithKatex(description))
      : '';
  });

  envTestTone = computed<'neutral' | 'running' | 'success' | 'error'>(() => {
    if (this.isEnvTestRunning()) {
      return 'running';
    }
    const status = this.envTestJob()?.status;
    if (status === 'success') {
      return 'success';
    }
    if (status === 'failed') {
      return 'error';
    }
    return 'neutral';
  });

  envTestTitle = computed(() => {
    if (this.isEnvTestRunning()) {
      return 'Prueba de entorno en curso';
    }
    const job = this.envTestJob();
    if (!job) {
      return 'Sin pruebas de entorno';
    }
    switch (job.status) {
      case 'success':
        return 'Entorno listo';
      case 'failed':
        return 'La prueba falló';
      case 'canceled':
        return 'Prueba cancelada';
      case 'pending':
        return 'Prueba en cola';
      case 'pulling':
        return 'Descargando la imagen';
      case 'testing':
        return 'Validando el entorno';
      default:
        return 'Sin pruebas de entorno';
    }
  });

  envTestDetail = computed(() => {
    const job = this.envTestJob();
    if (!job) {
      return 'Ejecuta una prueba para validar el repositorio base, las dependencias y los satélites antes de la clase.';
    }
    if (this.isEnvTestRunning()) {
      return job.progress?.current_action || 'Preparando la prueba…';
    }
    if (job.status === 'failed') {
      return job.error_message || 'La prueba no pudo completarse.';
    }
    if (job.status === 'canceled') {
      return 'La prueba se canceló antes de terminar.';
    }
    if (job.status === 'success') {
      return 'Repositorio base, dependencias y satélites verificados.';
    }
    return job.progress?.current_action || '';
  });

  ngOnInit(): void {
    const courseId = this.route.snapshot.paramMap.get('courseId') ?? '';
    const exerciseId = this.route.snapshot.paramMap.get('id') ?? '';
    this.courseId.set(courseId);

    if (!exerciseId) {
      this.isLoading.set(false);
      this.loadError.set('No se indicó la práctica a mostrar.');
      return;
    }

    forkJoin({
      exercise: this.courseService.getExercise(exerciseId),
      labs: courseId
        ? this.courseService
            .getCourseLabs(courseId)
            .pipe(catchError(() => of([] as TeacherLabStats[])))
        : of([] as TeacherLabStats[])
    }).subscribe({
      next: ({ exercise, labs }) => {
        this.exercise.set(exercise);
        this.labStats.set(labs.find(lab => lab.id === exerciseId) ?? null);
        this.isLoading.set(false);
        this.loadRubric(exerciseId);
        this.registerHelpGuides(exercise);
        if (exercise.environment_type === 'IDE_PERSISTENTE') {
          this.loadLatestEnvTest(exerciseId);
          if (this.hasDatabase()) {
            this.loadStudentDatabases(exerciseId);
          }
        }
      },
      error: () => {
        this.isLoading.set(false);
        this.loadError.set('No se pudo cargar la práctica. Revisa que siga existiendo en la materia.');
      }
    });
  }

  selectCase(index: number): void {
    this.selectedCaseIndex.set(index);
  }

  /**
   * Abre el IDE de la práctica en una pestaña nueva. La pestaña se abre antes de
   * pedir el entorno, con la respuesta ya en camino: así el navegador no la toma
   * por ventana emergente y no queda una pestaña en blanco si la apertura falla.
   */
  openIde(): void {
    const practice = this.exercise();
    if (!practice || this.isOpeningIde()) {
      return;
    }

    // El query `v` evita que el navegador reutilice una copia vieja de la página.
    const tab = window.open('/entorno.html?v=2', '_blank');
    this.ideError.set(null);
    this.isOpeningIde.set(true);

    this.environment.openPracticeIDE(this.courseId(), practice.id).subscribe({
      next: session => {
        this.isOpeningIde.set(false);
        this.ideQuota.set(session ? {
          memory_limit_mb: session.memory_limit_mb,
          memory_profile_mb: session.memory_profile_mb,
          cpu_millis: session.cpu_millis
        } : null);
        if (!session?.access_url) {
          tab?.close();
          this.ideError.set('El entorno arrancó pero todavía no tiene una URL de acceso.');
          return;
        }
        if (tab) {
          tab.opener = null;
          tab.location.href = session.access_url;
          return;
        }
        // Sin pestaña disponible (el navegador bloqueó la ventana emergente), el
        // entorno ya está corriendo: se abre en esta misma pestaña.
        window.location.assign(session.access_url);
      },
      error: err => {
        this.isOpeningIde.set(false);
        tab?.close();
        this.ideError.set(this.environment.describePracticeIDEError(err));
      }
    });
  }

  /** Muestra la cuota de CPU en vCPU con el mismo criterio que la ficha del alumno. */
  formatCpuMillis(millis: number): string {
    const cores = millis / 1000;
    return `${Number.isInteger(cores) ? cores : cores.toFixed(2)} vCPU`;
  }

  startEnvTest(): void {
    const exercise = this.exercise();
    if (!exercise || this.isEnvTestRunning()) {
      return;
    }

    this.envTestError.set(null);
    this.isEnvTestRunning.set(true);
    this.practiceEnvTest.start(this.courseId(), exercise.id).subscribe({
      next: job => {
        this.envTestJob.set(job);
        this.pollEnvTest(job.id);
      },
      error: err => {
        this.isEnvTestRunning.set(false);
        this.envTestError.set(
          err?.message || err?.error?.message || 'No se pudo iniciar la prueba de entorno.'
        );
      }
    });
  }

  cancelEnvTest(): void {
    const job = this.envTestJob();
    if (!job) {
      return;
    }

    this.practiceEnvTest.cancelJob(job.id).subscribe({
      next: () => {
        this.stopEnvTestPoll();
        this.isEnvTestRunning.set(false);
        this.envTestJob.update(current =>
          current ? { ...current, status: 'canceled' } : current
        );
      },
      error: () => this.envTestError.set('No se pudo cancelar la prueba de entorno.')
    });
  }

  openFuzzingModal(): void {
    const exercise = this.exercise();
    if (!exercise) {
      return;
    }
    this.selectedFuzzExercise.set({ id: exercise.id, title: exercise.title });
  }

  closeFuzzingModal(): void {
    this.selectedFuzzExercise.set(null);
  }

  onFuzzCasesApplied(): void {
    const exerciseId = this.exercise()?.id;
    if (!exerciseId) {
      return;
    }

    this.courseService
      .getExercise(exerciseId)
      .pipe(catchError(() => of(null)))
      .subscribe(exercise => {
        if (!exercise) {
          return;
        }
        this.exercise.set(exercise);
        const lastIndex = this.testCases().length - 1;
        if (this.selectedCaseIndex() > lastIndex) {
          this.selectedCaseIndex.set(Math.max(lastIndex, 0));
        }
      });
  }

  caseTitle(testCase: TestCaseDTO, index: number): string {
    const description = testCase.description?.trim();
    return description ? description : `Caso ${index + 1}`;
  }

  caseVisibility(testCase: TestCaseDTO): 'Público' | 'Oculto' | 'Ejemplo' {
    if (testCase.visibility === 'example' || testCase.is_sample) {
      return 'Ejemplo';
    }
    if (testCase.visibility === 'hidden' || testCase.is_hidden) {
      return 'Oculto';
    }
    return 'Público';
  }

  isHiddenCase(testCase: TestCaseDTO): boolean {
    return this.caseVisibility(testCase) === 'Oculto';
  }

  casePoints(testCase: TestCaseDTO): string {
    const weight = testCase.weight ?? 0;
    return weight > 0 ? `${weight} pts` : 'Sin puntaje';
  }

  rubricShare(weight: number): number {
    const total = this.rubricTotal();
    if (total <= 0) {
      return 0;
    }
    return Math.round((weight / total) * 100);
  }

  private loadLatestEnvTest(exerciseId: string): void {
    this.practiceEnvTest
      .latest(exerciseId)
      .pipe(catchError(() => of(null)))
      .subscribe(job => {
        if (!job) {
          return;
        }
        this.envTestJob.set(job);
        if (!this.practiceEnvTest.isTerminal(job.status)) {
          this.pollEnvTest(job.id);
        }
      });
  }

  private pollEnvTest(jobId: string): void {
    this.stopEnvTestPoll();
    this.isEnvTestRunning.set(true);
    this.envTestPoll = this.practiceEnvTest.pollJob(jobId).subscribe({
      next: job => {
        this.envTestJob.set(job);
        if (this.practiceEnvTest.isTerminal(job.status)) {
          this.isEnvTestRunning.set(false);
        }
      },
      error: () => {
        this.isEnvTestRunning.set(false);
        this.envTestError.set('Se perdió el estado de la prueba de entorno.');
      }
    });
  }

  private stopEnvTestPoll(): void {
    this.envTestPoll?.unsubscribe();
    this.envTestPoll = undefined;
  }

  askUnpublish(): void {
    this.unpublishError.set(null);
    this.showUnpublishModal.set(true);
  }

  confirmUnpublish(): void {
    const exercise = this.exercise();
    if (!exercise || this.isUnpublishing()) {
      return;
    }

    this.isUnpublishing.set(true);
    this.courseService.unpublishExercise(exercise.id).subscribe({
      next: () => {
        this.isUnpublishing.set(false);
        this.showUnpublishModal.set(false);
        this.exercise.update(current => (current ? { ...current, status: 'draft' } : current));
      },
      error: err => {
        this.isUnpublishing.set(false);
        this.showUnpublishModal.set(false);
        this.unpublishError.set(err?.error?.message || 'No se pudo devolver la práctica a borrador.');
      }
    });
  }

  private registerHelpGuides(exercise: ExerciseDetailDTO): void {
    this.help.registerScreen('teacher-practice-detail');
    const isIde = exercise.environment_type === 'IDE_PERSISTENTE';
    const hasDatabase = this.hasDatabase();
    this.help.registerGuides('teacher-practice-detail', {
      tour: {
        label: 'Recorrido por la ficha de práctica',
        hint: 'Descubrí los parámetros técnicos, consigna, criterios y gestión de bases.',
        run: () => {
          this.tourService.start(buildPracticeDetailTour(isIde, hasDatabase));
        }
      },
      tutorial: {
        label: 'Cómo explorar la ficha de una práctica',
        hint: 'Aprendé a alternar secciones compactas y validar la actividad previa a clase.',
        run: () => {
          this.tutorialService.start(
            buildPracticeDetailTutorial({
              isIde: () => this.isIde(),
              isConsignaExpanded: () => this.isDescriptionExpanded(),
              isEvalExpanded: () => this.isEvalExpanded(),
              hasDatabase: () => this.hasDatabase(),
              isDatabasesExpanded: () => this.isDatabasesExpanded()
            })
          );
        }
      }
    });
  }

  ngOnDestroy(): void {
    this.stopEnvTestPoll();
    this.databasesSub?.unsubscribe();
    this.help.unregisterScreen('teacher-practice-detail');
    this.help.unregisterGuides('teacher-practice-detail');
    this.tourService.destroy();
    this.tutorialService.exit();
  }

  loadStudentDatabases(exerciseId = this.exercise()?.id ?? ''): void {
    const courseId = this.courseId();
    if (!exerciseId || !courseId) {
      return;
    }
    this.isLoadingDatabases.set(true);
    this.databasesError.set(null);
    this.databasesSub?.unsubscribe();
    this.databasesSub = this.practiceEnvTest
      .listStudentDatabases(courseId, exerciseId)
      .subscribe({
        next: databases => {
          this.studentDatabases.set(databases);
          this.isLoadingDatabases.set(false);
        },
        error: err => {
          this.isLoadingDatabases.set(false);
          this.databasesError.set(
            err?.error?.message || 'No se pudieron cargar las bases de los alumnos.'
          );
        }
      });
  }

  askResetDatabase(database: StudentPracticeDatabase): void {
    this.databaseMessage.set(null);
    this.pendingDatabaseReset.set(database);
  }

  cancelResetDatabase(): void {
    this.pendingDatabaseReset.set(null);
  }

  confirmResetDatabase(): void {
    const pending = this.pendingDatabaseReset();
    const exerciseId = this.exercise()?.id;
    if (!pending || !exerciseId) {
      return;
    }

    this.resettingStudentId.set(pending.student_id);
    this.practiceEnvTest
      .resetStudentDatabase(this.courseId(), exerciseId, pending.student_id)
      .subscribe({
        next: () => {
          this.resettingStudentId.set(null);
          this.pendingDatabaseReset.set(null);
          this.databaseMessage.set(
            `Base de ${pending.student_name} reiniciada con el script vigente.`
          );
          this.loadStudentDatabases(exerciseId);
        },
        error: err => {
          this.resettingStudentId.set(null);
          this.pendingDatabaseReset.set(null);
          this.databasesError.set(
            err?.error?.message || 'No se pudo reiniciar la base del alumno.'
          );
        }
      });
  }

  private loadRubric(exerciseId: string): void {
    this.http
      .get<ApiResponse<RubricDTO> | RubricDTO>(`/api/v1/exercises/${exerciseId}/rubric`)
      .pipe(
        map(res =>
          (res && typeof res === 'object' && 'data' in res
            ? (res as ApiResponse<RubricDTO>).data
            : res) as RubricDTO | null
        ),
        catchError(() => of(null))
      )
      .subscribe(rubric => {
        this.rubric.set(rubric?.criteria?.length ? rubric : null);
      });
  }
}
