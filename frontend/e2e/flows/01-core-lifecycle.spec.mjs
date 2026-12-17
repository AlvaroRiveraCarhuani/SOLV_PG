import { expect, test } from '@playwright/test';
import {
  CANONICAL_ACTORS,
  createAuthenticatedRoleSession
} from '../fixtures/auth-roles.fixture.mjs';
import { createForensicMonitor } from '../fixtures/forensic-logger.fixture.mjs';
import { selectTeacherOption } from '../fixtures/authoring.fixture.mjs';

test.describe.configure({ mode: 'serial' });

test.describe('Flujo Core 01: Admin (Constructor) -> Docente (Curso y Ejercicio) -> Estudiante (Evaluación AC) -> SpeedGrader', () => {
  const runId = Date.now().toString().slice(-6);
  const templateName = `E2E Dual Python 3.12 #${runId}`;
  const courseName = `Algoritmos y Programación E2E #${runId}`;
  const courseCode = `E2E-${runId}`;
  const exerciseTitle = `Suma de Dos Enteros #${runId}`;
  const canonicalSolution = 'a, b = map(int, input().split())\nprint(a + b)\n';

  let sharedState = {
    templateId: '',
    courseId: '',
    exerciseId: '',
    submissionId: ''
  };

  test('Ejecuta el ciclo multi-rol completo con corte inmediato ante fallos', async ({ browser }, testInfo) => {
    test.setTimeout(600_000);
    const forensic = createForensicMonitor();
    const baseURL = process.env.E2E_BASE_URL || 'http://localhost:4200';

    const adminSession = await createAuthenticatedRoleSession(browser, 'admin', baseURL);
    const teacherSession = await createAuthenticatedRoleSession(browser, 'teacher', baseURL);
    const studentSession = await createAuthenticatedRoleSession(browser, 'student', baseURL);

    const { page: adminPage } = adminSession;
    const { page: teacherPage } = teacherSession;
    const { page: studentPage } = studentSession;

    forensic.attachToPage(adminPage, 'admin');
    forensic.attachToPage(teacherPage, 'teacher');
    forensic.attachToPage(studentPage, 'student');

    try {
      // =========================================================================
      // ETAPA 1: ADMINISTRADOR — CATÁLOGO Y CONSTRUCTOR DE ENTORNOS
      // =========================================================================
      await test.step('Etapa 1.1: Admin verifica el Catálogo de Tecnologías (/admin/tecnologias)', async () => {
        await adminPage.bringToFront();
        forensic.recordStep('Admin abre el Catálogo de Tecnologías');
        await adminPage.goto('/admin/tecnologias');
        await expect(adminPage.locator('h1.page-title')).toContainText('Catálogo de Tecnologías');
        // El catálogo pagina de a 12 y ordena por nombre: se busca la tecnología.
        const techSearch = adminPage.locator('search-bar input');
        await techSearch.fill('Python 3.12');
        await expect(adminPage.getByText('Python 3.12').first()).toBeVisible();
      });

      await test.step('Etapa 1.2: Admin construye, verifica y publica una Plantilla Oficial Dual (/admin/plantillas/nueva)', async () => {
        forensic.recordStep('Admin abre Constructor de Entornos');
        await adminPage.goto('/admin/plantillas/nueva');
        await expect(adminPage.locator('h1.page-title')).toContainText('Registrar Nueva Plantilla Oficial');

        // La modalidad dual cubre Entorno de Desarrollo y Entorno de Evaluación
        // sobre la misma plantilla.
        const dualCard = adminPage.locator('button.modality', {
          has: adminPage.locator('.modality-name', { hasText: 'Modo dual' })
        });
        await expect(dualCard).toBeVisible();
        await dualCard.click();
        await expect(dualCard).toHaveClass(/is-selected/);

        // Seleccionar Python 3.12 en Columna 1
        const pythonCard = adminPage.locator('.tech-component-card', { hasText: 'Python 3.12' }).first();
        await expect(pythonCard).toBeVisible();
        await pythonCard.click();
        await expect(pythonCard).toHaveClass(/selected/);

        // Asignar nombre único de plantilla
        const nameInput = adminPage.locator('#studio-tpl-name');
        await nameInput.fill(templateName);

        // Seleccionar primera categoría académica disponible si el combobox tiene opciones
        const categoryInput = adminPage.locator('#studio-tpl-category input[role="combobox"]');
        if (await categoryInput.isVisible()) {
          await categoryInput.click();
          const firstOption = adminPage.locator('#studio-tpl-category [role="option"]').first();
          if (await firstOption.isVisible().catch(() => false)) {
            await firstOption.click();
          }
        }

        // Verificar síntesis en el panel derecho
        const sidebar = adminPage.locator('studio-summary-sidebar');
        await expect(sidebar).toContainText(templateName);
        await expect(sidebar).toContainText('python:3.12-slim-bookworm');

        // Comprobar funcionamiento si el botón está habilitado (o requerido antes de publicar)
        const publishBtn = sidebar.locator('button', { hasText: 'Publicar Plantilla Oficial' });
        const verifyBtn = sidebar.locator('button', { hasText: 'Comprobar funcionamiento' });
        await expect(verifyBtn).toBeEnabled();

        // Ejecutar comprobación real de funcionamiento contra Docker
        forensic.recordStep('Admin ejecuta Comprobar funcionamiento en Constructor');
        await verifyBtn.click();
        await expect(sidebar.getByText('¡Entorno Verificado!')).toBeVisible({ timeout: 180_000 });

        // Publicar Plantilla Oficial y capturar el ID creado
        forensic.recordStep('Admin publica Plantilla Oficial');
        await expect(publishBtn).toBeEnabled();
        const [createTplResp] = await Promise.all([
          adminPage.waitForResponse(
            (r) => r.url().includes('/api/v1/admin/templates') && r.request().method() === 'POST'
          ),
          publishBtn.click()
        ]);

        expect(createTplResp.status()).toBeLessThan(300);
        const createdTplBody = await createTplResp.json().catch(() => ({}));
        sharedState.templateId = createdTplBody?.data?.id || createdTplBody?.id || '';

        // Verificar redirección al catálogo activo y presencia de la plantilla
        await expect(adminPage).toHaveURL(/\/admin\/plantillas/);
        const searchInput = adminPage.locator('search-bar input');
        await searchInput.fill(templateName);
        await expect(adminPage.getByText(templateName).first()).toBeVisible();
      });

      // =========================================================================
      // ETAPA 2: ADMINISTRADOR — ALTA DE CURSO Y MATRÍCULA DE ESTUDIANTE
      // =========================================================================
      await test.step('Etapa 2: Admin crea Curso Institucional con Docente Titular y matricula al Estudiante (/admin/cursos)', async () => {
        forensic.recordStep('Admin navega a /admin/cursos para crear materia');
        await adminPage.goto('/admin/cursos', { waitUntil: 'networkidle' });
        await expect(adminPage.locator('h1.page-title')).toContainText('Cursos y Periodos Académicos');

        const newCourseBtn = adminPage.locator('button', { hasText: 'Nuevo Curso' });
        await newCourseBtn.click();

        const modal = adminPage.locator('course-create-modal .modal-dialog');
        await expect(modal).toBeVisible();

        await modal.locator('#courseName').fill(courseName);
        await modal.locator('#courseCode').fill(courseCode);

        // Seleccionar Docente Titular (Alvaro Rivera)
        await selectTeacherOption(adminPage, modal, CANONICAL_ACTORS.teacher.email);

        // El curso necesita la misma plantilla homologada creada en la Etapa 1
        // para que el borrador del ejercicio herede un template_id válido.
        const submitCourseBtn = modal.locator('button', { hasText: 'Crear Curso' });
        const injectBaseTemplate = async (route) => {
          if (route.request().method() !== 'POST') {
            await route.continue();
            return;
          }
          const payload = route.request().postDataJSON();
          await route.continue({
            postData: JSON.stringify({ ...payload, template_id: sharedState.templateId }),
            headers: { ...route.request().headers(), 'content-type': 'application/json' }
          });
        };
        await adminPage.route('**/api/v1/subjects', injectBaseTemplate);
        const [createCourseResp] = await Promise.all([
          adminPage.waitForResponse(
            (r) => r.url().includes('/api/v1/subjects') && r.request().method() === 'POST'
          ),
          submitCourseBtn.click()
        ]);
        await adminPage.unroute('**/api/v1/subjects', injectBaseTemplate);

        expect(createCourseResp.status()).toBe(201);
        const createdCourse = await createCourseResp.json();
        sharedState.courseId = createdCourse?.data?.id || createdCourse?.id || '';
        expect(sharedState.courseId).toBeTruthy();

        // Matricular al estudiante canónico en el curso recién creado
        forensic.recordStep('Admin matricula al estudiante en el curso creado', {
          courseId: sharedState.courseId,
          studentId: CANONICAL_ACTORS.student.id
        });
        const enrollStatus = await adminPage.evaluate(
          async ({ courseId, studentId }) => {
            const token = window.sessionStorage.getItem('solv_token');
            const resp = await fetch(`/api/v1/subjects/${courseId}/enroll`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {})
              },
              body: JSON.stringify({ student_id: studentId })
            });
            return { status: resp.status, body: await resp.text() };
          },
          { courseId: sharedState.courseId, studentId: CANONICAL_ACTORS.student.id }
        );
        expect(enrollStatus.status).toBe(201);
      });

      // =========================================================================
      // ETAPA 3: DOCENTE — CREACIÓN Y PUBLICACIÓN DE EJERCICIO CON JUEZ VIRTUAL
      // =========================================================================
      await test.step('Etapa 3: Docente entra a su curso, crea un ejercicio con la plantilla homologada y lo publica', async () => {
        await teacherPage.bringToFront();
        forensic.recordStep('Docente abre el detalle de su curso', { courseId: sharedState.courseId });
        await teacherPage.goto(`/teacher/cursos/${sharedState.courseId}`);
        // El detalle del curso resuelve el nombre contra la API después del
        // primer render; el fallback "Detalle del Curso" aparece mientras carga.
        await expect(teacherPage.locator('h1.page-title')).toContainText(courseName, {
          timeout: 45000
        });

        // Abrir editor de nuevo ejercicio
        const newLabBtn = teacherPage.getByRole('button', { name: 'Nuevo Laboratorio' });
        await newLabBtn.click();
        await expect(teacherPage).toHaveURL(new RegExp(`/teacher/cursos/${sharedState.courseId}/ejercicios/nuevo`));

        // Paso 1: Identidad, Lenguaje y Enunciado
        forensic.recordStep('Docente completa Paso 1 del Editor de Ejercicios');
        await teacherPage.locator('#exercise-title').fill(exerciseTitle);

        // Los lenguajes se eligen con chips; el chip fija la plantilla del lenguaje.
        const pythonChip = teacherPage
          .locator('#allowed-languages-group button.lang-chip')
          .filter({ hasText: /python/i })
          .first();
        await expect(pythonChip).toBeVisible({ timeout: 45000 });
        await pythonChip.click();

        // Con título y plantilla, el autoguardado crea el borrador y redirige al
        // editor del ejercicio persistido (/ejercicios/{id}/editar). El
        // componente nuevo vuelve a la sección 1: hay que esperar el cambio
        // antes de seguir escribiendo o de navegar de sección.
        await teacherPage.waitForURL(/\/ejercicios\/[0-9a-f-]{36}\/editar/, { timeout: 45000 });

        // Dar margen al arranque del contenedor del juez; el valor por defecto
        // de 1000 ms incluye el inicio de Docker y vuelve intermitente el AC.
        const timeLimitDetails = teacherPage.locator('details.advanced-limit-details');
        if (await timeLimitDetails.isVisible().catch(() => false)) {
          await timeLimitDetails.locator('summary').click();
          await teacherPage.locator('#time-limit').fill('5000');
        }

        // Agregar etiqueta temática
        const tagInput = teacherPage.locator('#exercise-tag-input');
        if (await tagInput.isVisible()) {
          await tagInput.fill('aritmetica');
          await tagInput.press('Enter');
        }

        // Escribir enunciado
        const statementArea = teacherPage.locator('#statement-description');
        await statementArea.fill(
          'Dados dos números enteros separados por espacio, imprime su suma exacta en la salida estándar.'
        );

        // La solución de referencia y los casos viven en la segunda sección.
        forensic.recordStep('Docente completa solución de referencia y casos de prueba');
        await teacherPage.locator('stepper-nav button.nav-item').nth(1).click();
        await expect(teacherPage.locator('#reference-solution-section')).toBeVisible();

        // Escribir la solución canónica en el editor CodeMirror
        const cmContent = teacherPage.locator('#reference-solution-section .cm-content').first();
        await cmContent.click();
        await teacherPage.keyboard.press('Control+A');
        await teacherPage.keyboard.type(canonicalSolution);

        // Agregar Caso #1 (Ejemplo) y Caso #2 (Oculto)
        const addCaseBtn = teacherPage.locator('cases-table button', { hasText: 'Agregar Caso' });
        await addCaseBtn.click();
        await addCaseBtn.click();

        const caseRows = teacherPage.locator('cases-table tbody tr.case-row');
        await expect(caseRows).toHaveCount(2);

        // Llenar Caso #1 (stdin: "2 3", stdout: "5"). La primera fila queda con
        // la visibilidad por defecto (pública), que es la que ve el estudiante.
        await caseRows.nth(0).locator('td.col-input textarea').fill('2 3');
        await caseRows.nth(0).locator('td.col-output textarea').fill('5');

        // Llenar Caso #2 (stdin: "10 25", stdout: "35", visibilidad: Oculto)
        await caseRows.nth(1).locator('td.col-input textarea').fill('10 25');
        await caseRows.nth(1).locator('td.col-output textarea').fill('35');
        const visCombo1 = caseRows.nth(1).locator('td.col-vis input[role="combobox"]');
        await visCombo1.click();
        // Solo la opción visible: las filas cerradas dejan sus opciones en el
        // DOM y un locator sin :visible puede resolver a una copia oculta.
        await caseRows
          .nth(1)
          .locator('td.col-vis [role="option"]:visible', { hasText: /Oculto/i })
          .first()
          .click();

        // Checklist y Publicación
        forensic.recordStep('Docente verifica el checklist y publica el ejercicio');
        // Publicar: el botón de la cabecera abre el preflight o la confirmación,
        // según haya avisos o no. Los dos modales publican con el mismo botón.
        await teacherPage.locator('.publish-btn').click();
        const publishNowBtn = teacherPage
          .locator('preflight-modal button, confirm-modal button', { hasText: 'Publicar ahora' })
          .first();
        await expect(publishNowBtn).toBeVisible();

        // El preflight deja el botón deshabilitado hasta aceptar los avisos.
        const acceptWarnings = teacherPage.locator('preflight-modal .accept-row input[type="checkbox"]');
        if (await acceptWarnings.isVisible().catch(() => false)) {
          await acceptWarnings.check();
        }
        await expect(publishNowBtn).toBeEnabled();

        const [publishResp] = await Promise.all([
          teacherPage.waitForResponse(
            (r) => r.url().includes('/publish') && r.request().method() === 'POST'
          ),
          publishNowBtn.click()
        ]);

        expect(publishResp.status()).toBe(200);

        // Extraer el exerciseId desde la URL de publicación (/api/v1/exercises/{id}/publish)
        const matchExId = publishResp.url().match(/\/api\/v1\/exercises\/([^/]+)\/publish/);
        sharedState.exerciseId = matchExId ? matchExId[1] : '';
        expect(sharedState.exerciseId).toBeTruthy();

        await expect(teacherPage.locator('.published-banner')).toBeVisible();
      });

      // =========================================================================
      // ETAPA 4: ESTUDIANTE (MAPA CURRICULAR Y ENTREGA AC) + DOCENTE (SPEEDGRADER)
      // =========================================================================
      await test.step('Etapa 4.1: Estudiante ve el curso y el ejercicio en su Mapa Curricular y envía solución AC al Juez', async () => {
        await studentPage.bringToFront();
        forensic.recordStep('Estudiante abre su panel principal (/student)');
        // El panel del estudiante no lista todas las materias: se entra directo
        // al detalle del curso recién creado.
        await studentPage.goto(`/student/courses/${sharedState.courseId}`);
        await expect(studentPage).toHaveURL(new RegExp(`/student/courses/${sharedState.courseId}`));

        const curricularMap = studentPage.locator('curricular-map');
        await expect(curricularMap).toBeVisible();
        await expect(curricularMap.getByText(exerciseTitle)).toBeVisible();

        // Ejecutar la entrega del estudiante contra el motor de evaluación real y persistir la entrega
        forensic.recordStep('Estudiante envía solución en Python al Juez Virtual y registra su entrega', {
          exerciseId: sharedState.exerciseId
        });

        const evalAndSubmit = await studentPage.evaluate(
          async ({ exerciseId, studentId, sourceCode }) => {
            const token = window.sessionStorage.getItem('solv_token');
            const headers = {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {})
            };

            const sourceCodeB64 = btoa(sourceCode);
            const evalResp = await fetch('/api/v1/evaluations', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                exercise_id: exerciseId,
                language: 'python',
                source_code_b64: sourceCodeB64
              })
            });
            const evalJson = await evalResp.json().catch(() => ({}));
            const evalData = evalJson?.data || evalJson;

            if (evalResp.status !== 200 || evalData?.verdict !== 'AC') {
              return {
                ok: false,
                stage: 'evaluation',
                status: evalResp.status,
                evalData
              };
            }

            const subResp = await fetch('/api/v1/submissions', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                exercise_id: exerciseId,
                student_id: studentId,
                code: sourceCode,
                verdict: evalData.verdict,
                evaluation_receipt: evalData.evaluation_receipt,
                execution_time_ms: evalData.execution_time_ms || 15,
                memory_used_mb: Math.round(evalData.memory_used_mb || 12)
              })
            });
            const subData = await subResp.json().catch(() => ({}));

            return {
              ok: subResp.status === 201,
              stage: 'submission',
              evalStatus: evalResp.status,
              subStatus: subResp.status,
              verdict: evalData.verdict,
              submissionId: subData?.id || subData?.data?.id || ''
            };
          },
          {
            exerciseId: sharedState.exerciseId,
            studentId: CANONICAL_ACTORS.student.id,
            sourceCode: canonicalSolution
          }
        );

        expect(evalAndSubmit.ok, `Fallo en evaluación/entrega: ${JSON.stringify(evalAndSubmit)}`).toBe(true);
        expect(evalAndSubmit.verdict).toBe('AC');
        sharedState.submissionId = evalAndSubmit.submissionId;
        expect(sharedState.submissionId).toBeTruthy();
      });

      await test.step('Etapa 4.2: Docente verifica la entrega en la Cola de Entregas y la audita en SpeedGrader', async () => {
        await teacherPage.bringToFront();
        forensic.recordStep('Docente abre Cola de Entregas del curso y entra a SpeedGrader', {
          submissionId: sharedState.submissionId
        });

        await teacherPage.goto(`/teacher/cursos/${sharedState.courseId}`);
        await expect(teacherPage.locator('h1.page-title')).toBeVisible();
        // Las secciones del curso (Prácticas, Entregas, Estudiantes, Notas)
        // viven en la navegación lateral, no en pestañas.
        const submissionsTab = teacherPage.locator('nav.course-sections button.section-item', {
          hasText: 'Entregas'
        });
        await expect(submissionsTab).toBeVisible();
        await submissionsTab.click();

        const submissionsTable = teacherPage.locator('.submissions-view table.data-table');
        await expect(submissionsTable).toBeVisible();
        await expect(submissionsTable).toContainText(exerciseTitle);
        await expect(submissionsTable).toContainText('Cumple');

        const speedGraderLink = submissionsTable
          .locator(`a[href*="/teacher/revision/${sharedState.submissionId}"]`)
          .first();
        await expect(speedGraderLink).toBeVisible();
        await speedGraderLink.click();

        await expect(teacherPage).toHaveURL(new RegExp(`/teacher/revision/${sharedState.submissionId}`));
        await expect(teacherPage.locator('speed-grader-header')).toContainText(exerciseTitle);
        await expect(
          teacherPage.locator('speed-grader-eval-panel .verdict-section verdict-badge')
        ).toContainText('Cumple');
        await expect(teacherPage.locator('speed-grader-code-viewer')).toContainText('map(int, input().split())');
      });
    } catch (err) {
      await forensic.flushOnTestEnd(
        {
          ...testInfo,
          status: 'failed',
          expectedStatus: 'passed',
          error: { message: err?.message || String(err), stack: err?.stack || '' }
        },
        {
          admin: adminPage,
          teacher: teacherPage,
          student: studentPage
        }
      );
      throw err;
    } finally {
      await adminSession.context.close();
      await teacherSession.context.close();
      await studentSession.context.close();
    }
  });
});
