import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { PracticeEnvironment } from '@core/models/environment.model';
import { ProjectFile } from '@core/models/project-file.model';
import { RubricDTO } from '@core/models/rubric.model';
import { SubmissionComment } from '@core/models/submission-comment.model';

export interface StudentSubjectItem {
  subject: {
    id: string;
    name: string;
    code: string;
  };
  total_exercises?: number;
  completed_exercises?: number;
  submitted_exercises?: number;
  pending_review_exercises?: number;
  progress_percent?: number;
  submission_percent?: number;
}

export interface StudentRecentSubmission {
  id: string;
  exercise_id: string;
  exercise_title?: string;
  subject_code?: string;
  verdict: string;
  /** judge | rubric | override | legacy. Ausente cuando no hay veredicto. */
  verdict_origin?: string | null;
  score?: number | null;
  execution_time_ms: number;
  memory_used_mb: number;
  submitted_at: string;
}

export interface DueAssignment {
  exercise_id: string;
  title: string;
  subject_id: string;
  subject_name: string;
  subject_code: string;
  due_date: string;
  type: string;
}

export interface StudentDashboardData {
  student_id: string;
  tenant_id: string;
  subjects: StudentSubjectItem[];
  recent_submissions: StudentRecentSubmission[];
}

export type StudentAcademicStatus = 'pending' | 'in_progress' | 'completed' | 'overdue';

export interface StudentEvaluationItem {
  exercise_id: string;
  title: string;
  description: string;
  type: string;
  environment_type: string;
  purpose: 'class' | 'exam' | string;
  difficulty?: string;
  due_date?: string | null;
  subject_id: string;
  subject_name: string;
  subject_code: string;
  attempts_count: number;
  best_score?: number | null;
  last_verdict?: string;
  /** judge | rubric | override | legacy, del mismo registro que `last_verdict`. */
  last_verdict_origin?: string | null;
  last_submitted_at?: string | null;
  academic_status: StudentAcademicStatus;
}

export interface StudentSubmissionHistoryItem {
  id: string;
  exercise_id: string;
  exercise_title?: string;
  exercise_type?: string;
  exercise_purpose?: string;
  environment_type?: string;
  language?: string;
  files?: ProjectFile[];
  files_available?: boolean;
  subject_id?: string;
  subject_code?: string;
  subject_name?: string;
  code: string;
  verdict: string;
  /** Evidencia del bloqueo estático: `rule_id`, `message` y `line`. */
  ast_result?: unknown;
  /** judge | rubric | override | legacy. Ausente cuando no hay veredicto. */
  verdict_origin?: string | null;
  score?: number | null;
  execution_time_ms: number;
  memory_used_mb: number;
  manual_override?: boolean;
  override_reason?: string;
  submitted_at: string;
}

export interface CurricularExercise {
  id: string;
  title: string;
  difficulty?: string;
  purpose: string;
  environment_type?: string;
  due_date?: string | null;
  best_score?: number;
  attempts: number;
  submittable: boolean;
}

export interface CurricularModuleMap {
  id: string;
  title: string;
  description: string;
  order_index: number;
  pass_score: number;
  state: 'locked' | 'unlocked' | 'in_progress' | 'completed';
  lock_reason?: string;
  prerequisite_module_ids: string[];
  exercises: CurricularExercise[];
}

export interface CourseCurricularMap {
  course_id: string;
  modules: CurricularModuleMap[];
  unassigned_exercises: CurricularExercise[];
}

export interface StudentPublicTestCaseDTO {
  input: string;
  expected_output: string;
}

export interface StudentPublicExerciseDTO {
  id: string;
  subject_id?: string;
  title: string;
  description: string;
  type: string;
  environment_type?: string;
  difficulty?: string;
  tags?: string[];
  purpose?: string;
  exam_network?: 'none' | 'egress';
  exam_network_reason?: string;
  per_student_seed?: boolean;
  language?: string;
  /** Lenguajes que el entorno declara para esta práctica; el alumno elige uno. */
  allowed_languages?: string[];
  /** Código de partida por lenguaje, con claves canónicas. */
  boilerplates?: Record<string, string>;
  boilerplate?: string;
  time_limit_ms?: number;
  memory_mb?: number;
  memory_limit_mb?: number;
  constraints?: string[];
  public_test_cases?: StudentPublicTestCaseDTO[];
  allow_resubmit?: boolean;
  auto_checkpoint?: boolean;
  due_date?: string | null;
}

export interface PracticeEnvironmentProjectSubmissionDTO {
  submission_id: string;
  environment_id: string;
  exercise_id: string;
  verdict: string;
  verdict_origin?: string | null;
  score?: number | null;
}

export interface StudentCaseResultDTO {
  index: number;
  verdict: 'AC' | 'WA' | 'TLE' | 'RE' | 'AST_BLOCKED' | 'AST_VIOLATION' | 'SYSTEM_ERROR';
  duration_ms: number;
  message?: string;
  actual_output?: string;
}

export interface StudentEvaluationResultDTO {
  verdict: 'AC' | 'WA' | 'TLE' | 'RE' | 'AST_BLOCKED' | 'AST_VIOLATION' | 'SYSTEM_ERROR';
  execution_time_ms: number;
  memory_used_mb: number;
  message: string;
  failed_test_case?: {
    input: string;
    expected_output: string;
  };
  case_results?: StudentCaseResultDTO[];
  generated_cases?: unknown;
  /** Firma del servidor que respalda el veredicto al registrar la entrega. */
  evaluation_receipt?: string;
  is_test_run?: boolean;
}

export interface CreateStudentSubmissionPayload {
  exercise_id: string;
  student_id: string;
  code: string;
  verdict: string;
  execution_time_ms: number;
  memory_used_mb: number;
  generated_cases?: unknown;
  evaluation_receipt?: string;
}

@Injectable({
  providedIn: 'root'
})
export class StudentService {
  private http = inject(HttpClient);

  dashboardData = signal<StudentDashboardData | null>(null);
  dueAssignments = signal<DueAssignment[]>([]);
  evaluations = signal<StudentEvaluationItem[]>([]);
  submissionsHistory = signal<StudentSubmissionHistoryItem[]>([]);
  loading = signal<boolean>(false);
  error = signal<string | null>(null);
  /**
   * Las entregas por vencer se cargan aparte del resumen. Si ese pedido falla no
   * se puede afirmar que el alumno esté al día: la lista vacía es un fallo, no
   * un cero.
   */
  dueLoadFailed = signal<boolean>(false);

  async loadDashboard(): Promise<void> {      this.loading.set(true);
      this.error.set(null);
      this.dueLoadFailed.set(false);

    try {
      const [dash, due] = await Promise.all([
        firstValueFrom(this.http.get<StudentDashboardData>('/api/v1/student/dashboard', { withCredentials: true })).catch(() => null),
        firstValueFrom(this.http.get<DueAssignment[] | { data?: DueAssignment[] }>('/api/v1/student/assignments/due', { withCredentials: true })).catch(() => {
          this.dueLoadFailed.set(true);
          return null;
        })
      ]);

      if (dash) {
        this.dashboardData.set(dash);
      } else {
        this.dashboardData.set({
          student_id: '',
          tenant_id: '',
          subjects: [],
          recent_submissions: []
        });
      }

      this.dueAssignments.set(Array.isArray(due) ? due : (due?.data ?? []));
    } catch {
      this.error.set('No se pudo sincronizar el estado académico');
    } finally {
      this.loading.set(false);
    }
  }

  async loadEvaluations(): Promise<StudentEvaluationItem[]> {
    try {
      const resp = await firstValueFrom(
        this.http.get<StudentEvaluationItem[] | { data?: StudentEvaluationItem[] }>(
          '/api/v1/student/evaluations',
          { withCredentials: true }
        )
      );
      const list = Array.isArray(resp) ? resp : (resp?.data ?? []);
      this.evaluations.set(list);
      return list;
    } catch {
      this.evaluations.set([]);
      return [];
    }
  }

  async loadSubmissionsHistory(): Promise<StudentSubmissionHistoryItem[]> {
    try {
      const resp = await firstValueFrom(
        this.http.get<StudentSubmissionHistoryItem[] | { data?: StudentSubmissionHistoryItem[] }>(
          '/api/v1/student/submissions',
          { withCredentials: true }
        )
      );
      const list = Array.isArray(resp) ? resp : (resp?.data ?? []);
      this.submissionsHistory.set(list);
      return list;
    } catch {
      this.submissionsHistory.set([]);
      return [];
    }
  }

  /**
   * Borra del volumen las carpetas que se regeneran (node_modules, dist y
   * similares) y devuelve el espacio liberado con la medición nueva.
   */
  async purgeEnvironmentCaches(
    environmentId: string
  ): Promise<{ freed_mb: number; used_mb: number; limit_mb: number; state?: string }> {
    const resp = await firstValueFrom(
      this.http.post<
        { freed_mb: number; used_mb: number; limit_mb: number; state?: string } | {
          data?: { freed_mb: number; used_mb: number; limit_mb: number; state?: string };
        }
      >(`/api/v1/environments/${environmentId}/purge-caches`, {}, { withCredentials: true })
    );
    return resp && 'data' in resp && resp.data ? resp.data : (resp as { freed_mb: number; used_mb: number; limit_mb: number; state?: string });
  }

  async startEnvironment(subjectId: string, exerciseId?: string): Promise<PracticeEnvironment> {
    const payload = {
      subject_id: subjectId,
      ...(exerciseId ? { exercise_id: exerciseId } : {})
    };
    const resp = await firstValueFrom(
      this.http.post<PracticeEnvironment | { data?: PracticeEnvironment }>(
        '/api/v1/environments/start',
        payload,
        { withCredentials: true }
      )
    );
    const raw = resp && 'data' in resp && resp.data ? resp.data : (resp as PracticeEnvironment);
    const normalized: PracticeEnvironment = {
      ...raw,
      id: raw.id || raw.environment_id || '',
      last_activity_at: raw.last_activity_at || raw.last_heartbeat_at
    };
    await this.loadDashboard();
    return normalized;
  }

  async submitPracticeEnvironmentProject(
    environmentId: string,
    payload: { exercise_id: string; files?: Record<string, string> }
  ): Promise<PracticeEnvironmentProjectSubmissionDTO> {
    const resp = await firstValueFrom(
      this.http.post<PracticeEnvironmentProjectSubmissionDTO | { data?: PracticeEnvironmentProjectSubmissionDTO }>(
        `/api/v1/environments/${environmentId}/submit`,
        payload,
        { withCredentials: true }
      )
    );
    return resp && 'data' in resp && resp.data ? resp.data : (resp as PracticeEnvironmentProjectSubmissionDTO);
  }

  /**
   * Descarga el proyecto del entorno como un .zip reproducible para la
   * computadora del alumno. Los archivos los arma el backend; acá solo se
   * entrega el archivo con el nombre que indica el servidor.
   */
  async exportPracticeEnvironment(environmentId: string): Promise<{ blob: Blob; filename: string }> {
    const resp = await firstValueFrom(
      this.http.get(`/api/v1/student/environments/${environmentId}/export`, {
        observe: 'response',
        responseType: 'blob',
        withCredentials: true
      })
    );
    const disposition = resp.headers.get('Content-Disposition') ?? '';
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    return {
      blob: resp.body ?? new Blob([], { type: 'application/zip' }),
      filename: match?.[1] ?? 'proyecto-solv.zip'
    };
  }

  /**
   * Consulta si el alumno ya creó su entorno para una práctica. Es solo
   * lectura: el backend no arranca el contenedor, así que sirve para ofrecer
   * la descarga del proyecto sin abrir el laboratorio.
   */
  async getPracticeEnvironmentForExercise(
    subjectId: string,
    exerciseId: string
  ): Promise<PracticeEnvironment | null> {
    const resp = await firstValueFrom(
      this.http.get<
        | { data?: { environment?: PracticeEnvironment | null } }
        | { environment?: PracticeEnvironment | null }
      >('/api/v1/student/environments', {
        params: { subject_id: subjectId, exercise_id: exerciseId },
        withCredentials: true
      })
    );
    const raw =
      resp && 'data' in resp && resp.data
        ? resp.data.environment
        : (resp as { environment?: PracticeEnvironment | null }).environment;
    if (!raw) return null;
    return {
      ...raw,
      id: raw.id || raw.environment_id || '',
      last_activity_at: raw.last_activity_at || raw.last_heartbeat_at
    };
  }

  async pauseEnvironment(environmentId: string): Promise<void> {
    await firstValueFrom(
      this.http.post(`/api/v1/environments/${environmentId}/pause`, {})
    );
    await this.loadDashboard();
  }

  async getCourseCurricularMap(courseId: string): Promise<CourseCurricularMap | null> {
    try {
      const resp = await firstValueFrom(
        this.http.get<{ data: CourseCurricularMap; message?: string } | CourseCurricularMap>(
          `/api/v1/student/courses/${courseId}/map`,
          { withCredentials: true }
        )
      );
      if (resp && 'data' in resp && resp.data) {
        return resp.data;
      }
      if (resp && 'modules' in resp) {
        return resp as CourseCurricularMap;
      }
      return null;
    } catch {
      return null;
    }
  }

  async saveKeystrokeEvents(submissionId: string, events: unknown[]): Promise<void> {
    if (!submissionId || !events || events.length === 0) return;
    try {
      await firstValueFrom(
        this.http.post(`/api/v1/submissions/${submissionId}/keystroke-events`, { events }, { withCredentials: true })
      );
    } catch {
      // Ignored for non-blocking telemetry
    }
  }

  async getPublicExercise(exerciseId: string): Promise<StudentPublicExerciseDTO | null> {
    if (!exerciseId) return null;
    try {
      const resp = await firstValueFrom(
        this.http.get<{ data?: StudentPublicExerciseDTO } | StudentPublicExerciseDTO>(
          `/api/v1/exercises/${exerciseId}`,
          { withCredentials: true }
        )
      );
      if (resp && 'data' in resp && resp.data) {
        return resp.data;
      }
      if (resp && 'id' in resp) {
        return resp as StudentPublicExerciseDTO;
      }
      return null;
    } catch {
      return null;
    }
  }

  async evaluateExercise(payload: {
    exercise_id: string;
    language: string;
    source_code_b64: string;
    mode?: 'test' | 'submit';
  }): Promise<StudentEvaluationResultDTO> {
    const resp = await firstValueFrom(
      this.http.post<{ data?: StudentEvaluationResultDTO } | StudentEvaluationResultDTO>(
        '/api/v1/evaluations',
        payload,
        { withCredentials: true }
      )
    );
    if (resp && 'data' in resp && resp.data) {
      return resp.data;
    }
    return resp as StudentEvaluationResultDTO;
  }

  async submitExercise(payload: CreateStudentSubmissionPayload): Promise<{ id: string }> {
    const resp = await firstValueFrom(
      this.http.post<{ id?: string; data?: { id?: string } }>(
        '/api/v1/submissions',
        payload,
        { withCredentials: true }
      )
    );
    const id = resp?.id || resp?.data?.id || '';
    return { id };
  }

  async getSubmissionReview(submissionId: string): Promise<StudentSubmissionHistoryItem | null> {
    if (!submissionId) return null;
    let item = this.submissionsHistory().find((s) => s.id === submissionId);
    if (!item) {
      const history = await this.loadSubmissionsHistory();
      item = history.find((s) => s.id === submissionId);
    }
    return item ?? null;
  }

  async getSubmissionComments(submissionId: string): Promise<SubmissionComment[]> {
    if (!submissionId) return [];
    try {
      const resp = await firstValueFrom(
        this.http.get<SubmissionComment[] | { data?: SubmissionComment[] }>(
          `/api/v1/student/submissions/${submissionId}/comments`,
          { withCredentials: true }
        )
      );
      return Array.isArray(resp) ? resp : (resp?.data ?? []);
    } catch {
      return [];
    }
  }

  async getExerciseRubric(exerciseId: string): Promise<RubricDTO | null> {
    if (!exerciseId) return null;
    try {
      const resp = await firstValueFrom(
        this.http.get<RubricDTO | { data?: RubricDTO }>(
          `/api/v1/exercises/${exerciseId}/rubric`,
          { withCredentials: true }
        )
      );
      if (resp && 'criteria' in resp) {
        return resp as RubricDTO;
      }
      if (resp && 'data' in resp && resp.data) {
        return resp.data;
      }
      return null;
    } catch {
      return null;
    }
  }
}

