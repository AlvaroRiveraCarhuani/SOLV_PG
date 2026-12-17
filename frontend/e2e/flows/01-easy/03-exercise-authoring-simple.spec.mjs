import { expect, test } from '@playwright/test';
import {
  CANONICAL_ACTORS,
  createAuthenticatedRoleSession
} from '../../fixtures/auth-roles.fixture.mjs';
import { createForensicMonitor } from '../../fixtures/forensic-logger.fixture.mjs';

test.describe.configure({ mode: 'serial' });

test.describe('Categoría 01 (Fácil): Editor de Ejercicios en 3 Pasos y Resolución Básica', () => {
  const runId = Date.now().toString().slice(-6);
  const courseName = `Matemática Discreta E2E #${runId}`;
  const courseCode = `DISC-${runId}`;
  const exerciseTitle = `Multiplicación Simple #${runId}`;
  const canonicalSolution = 'a, b = map(int, input().split())\nprint(a * b)\n';

  let sharedState = {
    courseId: '',
    exerciseId: ''
  };

  test('Docente crea ejercicio en 3 pasos, publica y estudiante resuelve con AC', async ({ browser }, testInfo) => {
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
      // SETUP: ADMIN CREA MATERIA Y MATRICULA
      // =========================================================================
      await test.step('Setup: Admin crea materia y matricula alumno', async () => {
        await adminPage.bringToFront();
        forensic.recordStep('Setup de materia');

        await adminPage.goto("/");
        const courseRes = await adminPage.evaluate(async ({ cName, cCode, teacherId, studentId }) => {
          const token = window.sessionStorage.getItem('solv_token');
          const headers = {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          };

          const cResp = await fetch('/api/v1/subjects', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              name: cName,
              code: cCode,
              teacher_id: teacherId
            })
          });
          const cJson = await cResp.json();
          const courseId = cJson.data?.id || cJson.id;

          if (courseId) {
            await fetch(`/api/v1/subjects/${courseId}/enroll`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ student_id: studentId })
            });
          }
          return { ok: cResp.status === 201 || cResp.status === 200, courseId };
        }, {
          cName: courseName,
          cCode: courseCode,
          teacherId: CANONICAL_ACTORS.teacher.id,
          studentId: CANONICAL_ACTORS.student.id
        });

        expect(courseRes.ok).toBe(true);
        sharedState.courseId = courseRes.courseId;
      });

      // =========================================================================
      // PASO 1: DOCENTE ENTRA AL EDITOR Y CREA EL EJERCICIO
      // =========================================================================
      await test.step('Paso 1: Docente completa Paso 1 (Metadatos y Enunciado)', async () => {
        await teacherPage.bringToFront();
        forensic.recordStep('Docente entra a la materia y crea ejercicio');
        await teacherPage.goto(`/teacher/cursos/${sharedState.courseId}`, { waitUntil: 'domcontentloaded' });
        await expect(teacherPage).toHaveURL(new RegExp(`/teacher/cursos/${sharedState.courseId}`));
        await expect(teacherPage.locator('h1.course-name, h1.page-title')).toContainText(courseName, { timeout: 45_000 });

        const newLabBtn = teacherPage.getByRole('button', { name: 'Nuevo Laboratorio' });
        await expect(newLabBtn).toBeVisible({ timeout: 45_000 });
        await newLabBtn.click();
        await expect(teacherPage).toHaveURL(new RegExp(`/teacher/cursos/${sharedState.courseId}/ejercicios/nuevo`));

        // Lenguaje primero para fijar template_id antes del autoguardado (chips de lenguaje)
        const pythonChip = teacherPage
          .locator('#allowed-languages-group button.lang-chip')
          .filter({ hasText: /python/i })
          .first();
        await expect(pythonChip).toBeVisible({ timeout: 45_000 });
        await pythonChip.click();

        // Metadatos
        await teacherPage.locator('#exercise-title').fill(exerciseTitle);

        // Enunciado
        await teacherPage.locator('#statement-description').fill('Calcula el producto de dos números enteros.');

        const timeLimitDetails = teacherPage.locator('details.advanced-limit-details');
        if (await timeLimitDetails.isVisible().catch(() => false)) {
          await timeLimitDetails.locator('summary').click();
          await teacherPage.locator('#time-limit').fill('5000');
        }

        // El autoguardado crea el borrador y redirige a /ejercicios/{id}/editar
        await teacherPage.waitForURL(/\/ejercicios\/[0-9a-f-]{36}\/editar/, { timeout: 45_000 });
      });

      await test.step('Paso 2: Docente completa Paso 2 (Solución y Casos) y Paso 3 (Publicar)', async () => {
        forensic.recordStep('Docente completa solución, casos y publica');

        // Navegar a la segunda sección (Solución de referencia y casos)
        await teacherPage.locator('stepper-nav button.nav-item').nth(1).click();

        // Solución de referencia
        await expect(teacherPage.locator('#reference-solution-section')).toBeVisible({ timeout: 45_000 });
        const cmContent = teacherPage.locator('#reference-solution-section .cm-content').first();
        await cmContent.click();
        await teacherPage.keyboard.press('Control+A');
        await teacherPage.keyboard.insertText(canonicalSolution);

        // Agregar caso
        const addCaseBtn = teacherPage.locator('cases-table button', { hasText: 'Agregar Caso' });
        await addCaseBtn.click();

        const caseRows = teacherPage.locator('cases-table tbody tr.case-row');
        await expect(caseRows).toHaveCount(1);
        await caseRows.first().locator('td.col-input textarea').fill('4 5');
        await caseRows.first().locator('td.col-output textarea').fill('20');

        // Publicar desde el botón de cabecera (abre preflight o confirmación)
        const publishBtn = teacherPage.locator('.publish-btn');
        await expect(publishBtn).toBeEnabled({ timeout: 45_000 });
        await publishBtn.click();

        const confirmPublishBtn = teacherPage
          .locator('preflight-modal button, confirm-modal button', { hasText: 'Publicar ahora' })
          .first();
        await expect(confirmPublishBtn).toBeVisible({ timeout: 45_000 });

        const acceptWarnings = teacherPage.locator('preflight-modal .accept-row input[type="checkbox"]');
        if (await acceptWarnings.isVisible().catch(() => false)) {
          await acceptWarnings.check();
        }
        await expect(confirmPublishBtn).toBeEnabled({ timeout: 45_000 });

        const [publishResp] = await Promise.all([
          teacherPage.waitForResponse(r => r.url().includes('/publish') && r.request().method() === 'POST'),
          confirmPublishBtn.click()
        ]);

        const matchExId = publishResp.url().match(/\/api\/v1\/exercises\/([^/]+)\/publish/);
        const publishJson = await publishResp.json().catch(() => ({}));
        sharedState.exerciseId = matchExId ? matchExId[1] : (publishJson.data?.id || publishJson.id);
        await expect(teacherPage.locator('.published-banner')).toBeVisible({ timeout: 45_000 });
      });

      // =========================================================================
      // PASO 3: ESTUDIANTE RESUELVE Y OBTIENE AC
      // =========================================================================
      await test.step('Paso 3: Estudiante entra y resuelve el ejercicio con veredicto AC', async () => {
        await studentPage.bringToFront();
        forensic.recordStep('Estudiante envía solución y obtiene AC');
        await studentPage.goto(`/student/courses/${sharedState.courseId}`);
        await expect(studentPage.locator('h1.course-title, h1.page-title')).toContainText(courseName);

        const evalRes = await studentPage.evaluate(async ({ exId, solution }) => {
          const token = window.sessionStorage.getItem('solv_token');
          const resp = await fetch('/api/v1/evaluations', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {})
            },
            body: JSON.stringify({
              exercise_id: exId,
              language: 'python',
              source_code_b64: btoa(solution)
            })
          });
          const json = await resp.json();
          return json.data || json;
        }, { exId: sharedState.exerciseId, solution: canonicalSolution });

        expect(evalRes.verdict).toBe('AC');
      });
    } catch (err) {
      await forensic.flushOnTestEnd(
        {
          ...testInfo,
          status: 'failed',
          expectedStatus: 'passed',
          error: { message: err?.message || String(err), stack: err?.stack || '' }
        },
        { admin: adminPage, teacher: teacherPage, student: studentPage }
      );
      throw err;
    } finally {
      await adminSession.context.close();
      await teacherSession.context.close();
      await studentSession.context.close();
    }
  });
});
