/**
 * Helpers compartidos por los specs J0x de autoría del juez virtual.
 *
 * Nota de alcance: la plataforma NO expone UI de matrícula de estudiantes
 * (no existe ninguna llamada a `/api/v1/subjects/{id}/enroll` en el frontend).
 * Por eso la matriculación del estudiante canónico se hace contra la API
 * desde el contexto de la página del estudiante, igual que en los specs
 * heredados (`01-core-lifecycle`, `04-judge-verdicts`, `J01`).
 */

import { expect } from '@playwright/test';

/**
 * Elige el docente titular en el modal de alta de materia.
 *
 * La lista de docentes llega de la API después del primer render: si el
 * desplegable se abre antes de que llegue, queda vacío y la opción nunca
 * aparece por más que se espere. Por eso se reabre el combo hasta que la
 * opción esté visible, en vez de esperar sobre un desplegable ya abierto.
 */
export async function selectTeacherOption(adminPage, modal, teacherEmail) {
  const teacherField = modal.locator('form-field', { hasText: 'Docente Titular Asignado' });
  const teacherComboInput = teacherField.locator('input[role="combobox"]');
  const teacherOption = teacherField.locator('[role="option"]').first();

  await teacherComboInput.click();
  await teacherComboInput.fill(teacherEmail);
  await expect(teacherOption).toBeVisible({ timeout: 15_000 });
  await teacherOption.click();
}

export async function createCourseViaAdminUI(adminPage, { courseName, courseCode, teacherEmail }) {
  await adminPage.goto('/admin/cursos', { waitUntil: 'networkidle' });
  const newCourseBtn = adminPage.getByRole('button', { name: /Nuevo Curso/i });
  await expect(newCourseBtn).toBeVisible({ timeout: 45000 });

  const modal = adminPage.locator('course-create-modal .modal-dialog');
  // El listado se re-renderiza al cargar: un clic que llega antes de que el
  // botón quede estable no abre el modal. Se reintenta hasta verlo, con
  // tiempos explícitos para no esperar el timeout completo del test.
  await expect(async () => {
    if (!(await modal.isVisible())) {
      await newCourseBtn.click({ timeout: 10000 });
    }
    await expect(modal).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60000 });

  await modal.locator('#courseName').fill(courseName);
  await modal.locator('#courseCode').fill(courseCode);

  await selectTeacherOption(adminPage, modal, teacherEmail);

  const submitCourseBtn = modal.locator('button.btn-primary', { hasText: 'Crear Curso' });
  await expect(submitCourseBtn).toBeEnabled({ timeout: 45000 });
  const [createCourseRes] = await Promise.all([
    adminPage.waitForResponse(
      (res) => res.url().includes('/api/v1/subjects') && res.request().method() === 'POST',
      { timeout: 60000 }
    ),
    submitCourseBtn.click({ timeout: 15000 })
  ]);

  const courseBody = await createCourseRes.json();
  const courseId = courseBody?.id || courseBody?.data?.id || '';
  if (!courseId) {
    throw new Error(`No se pudo obtener el courseId: ${JSON.stringify(courseBody)}`);
  }
  return courseId;
}

export async function enrollStudentViaAPI(studentPage, courseId, studentId) {
  // sessionStorage solo es accesible en documentos con origen http(s).
  if (!/^https?:\/\//.test(studentPage.url())) {
    await studentPage.goto('/');
  }

  const status = await studentPage.evaluate(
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
      return resp.status;
    },
    { courseId, studentId }
  );

  if (![200, 201].includes(status)) {
    throw new Error(`La matriculación del estudiante falló con status ${status}`);
  }
  return status;
}

/** Escribe código en el editor CodeMirror del panel indicado. */
export async function typeInCodeMirror(page, editorLocator, code) {
  await editorLocator.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText(code);
}

/**
 * Autoría completa de un ejercicio de Juez Efímero por la UI del docente
 * (3 pasos) y su publicación. Devuelve el id del ejercicio publicado.
 *
 * @param {object} opts
 * @param {string} opts.courseId        Materia donde se crea el ejercicio.
 * @param {string} opts.courseName      Nombre de la materia (título de la página del docente).
 * @param {string} opts.title           Título del ejercicio.
 * @param {string} opts.statement       Enunciado (markdown).
 * @param {string} opts.referenceSolution Código de la solución de referencia.
 * @param {{input: string, expectedOutput: string}} opts.exampleCase Caso visible (Ejemplo).
 * @param {Array<{input: string, expectedOutput: string}>} opts.hiddenCases Casos ocultos (Oculto).
 * @param {object} [opts.astRules]      Configuración AST del Paso 3:
 *   - `prohibitedPatterns`: string con patrones separados por comas para el formulario "Prohibir".
 *   - `blockSystemModules`: boolean para la política "Restringir Módulos del Sistema Operativo".
 */
export async function authorJudgeExercise(teacherPage, opts) {
  const {
    courseId,
    courseName,
    title,
    statement,
    referenceSolution,
    exampleCase,
    hiddenCases = [],
    astRules = null
  } = opts;

  await teacherPage.goto(`/teacher/cursos/${courseId}`, { waitUntil: 'domcontentloaded' });
  await expect(teacherPage.locator('h1.page-title')).toContainText(courseName, { timeout: 45000 });

  const newLabBtn = teacherPage.getByRole('button', { name: 'Nuevo Laboratorio' });
  await expect(newLabBtn).toBeVisible({ timeout: 45000 });
  await newLabBtn.click();
  await expect(teacherPage).toHaveURL(new RegExp(`/teacher/cursos/${courseId}/ejercicios/nuevo`));

  // El lenguaje primero: fija template_id antes de que el título habilite el
  // autoguardado remoto del borrador. Los lenguajes se eligen con chips.
  const pythonChip = teacherPage
    .locator('#allowed-languages-group button.lang-chip')
    .filter({ hasText: /python/i })
    .first();
  await expect(pythonChip).toBeVisible({ timeout: 45000 });
  await pythonChip.click();

  await teacherPage.locator('#exercise-title').fill(title);
  await teacherPage.locator('#statement-description').fill(statement);

  // El límite por defecto (1 s) deja que el arranque del contenedor se coma el
  // presupuesto en una máquina cargada y un fallo rápido termine como TLE.
  // Los flujos que clasifican veredictos fijan un límite que separa ambos.
  if (opts.timeLimitMs) {
    const limitDetails = teacherPage.locator('details.advanced-limit-details');
    if (await limitDetails.count()) {
      // El campo vive detrás de un desplegable cerrado por defecto.
      await limitDetails.locator('summary').click();
      const timeLimitInput = limitDetails.locator('#time-limit');
      await timeLimitInput.fill(String(opts.timeLimitMs));
      await timeLimitInput.blur();
    }
  }

  // El autoguardado crea el borrador y redirige al editor del ejercicio
  // persistido (/ejercicios/{id}/editar). El componente nuevo vuelve a la
  // sección 1, así que hay que esperar el cambio antes de navegar de sección.
  await teacherPage.waitForURL(/\/ejercicios\/[0-9a-f-]{36}\/editar/, { timeout: 45000 });

  // La solución de referencia y los casos viven en la segunda sección.
  await teacherPage.locator('stepper-nav button.nav-item').nth(1).click();
  await expect(teacherPage.locator('#reference-solution-section')).toBeVisible({ timeout: 45000 });

  await typeInCodeMirror(
    teacherPage,
    teacherPage.locator('#reference-solution-section code-editor .cm-content').first(),
    referenceSolution
  );

  const addCaseBtn = teacherPage.locator('cases-table .toolbar-actions button.btn-primary', {
    hasText: 'Agregar Caso'
  });
  const caseRows = teacherPage.locator('cases-table tbody tr.case-row');

  // Caso de ejemplo (visible para el estudiante).
  await addCaseBtn.click();
  await expect(caseRows).toHaveCount(1);
  await caseRows.nth(0).locator('td.col-input textarea').fill(exampleCase.input);
  await caseRows.nth(0).locator('td.col-output textarea').fill(exampleCase.expectedOutput);

  // Casos ocultos (visibilidad "Oculto").
  for (let i = 0; i < hiddenCases.length; i++) {
    await addCaseBtn.click();
    await expect(caseRows).toHaveCount(i + 2);
    const row = caseRows.nth(i + 1);
    await row.locator('td.col-input textarea').fill(hiddenCases[i].input);
    await row.locator('td.col-output textarea').fill(hiddenCases[i].expectedOutput);
    const visInput = row.locator('td.col-vis input[role="combobox"]');
    await visInput.click();
    // Solo la opción visible: las filas cerradas dejan sus opciones en el DOM.
    await row.locator('td.col-vis [role="option"]:visible', { hasText: 'Oculto' }).first().click();
  }

  if (astRules) {
    // Las restricciones de código viven en la tercera sección del editor.
    await teacherPage.locator('stepper-nav button.nav-item').nth(2).click();
    const astSection = teacherPage.locator('details.advanced-section-details', {
      hasText: 'Restricciones didácticas de código'
    });
    // La sección se monta después del clic de navegación: hay que esperarla
    // antes de leer su estado, o el desplegable queda cerrado y el constructor
    // de reglas nunca se muestra.
    await expect(astSection).toBeVisible({ timeout: 45000 });
    if (!(await astSection.evaluate((el) => el.open))) {
      await astSection.locator('summary').click();
    }

    const astBuilder = teacherPage.locator('ast-rules-builder');
    await expect(astBuilder).toBeVisible({ timeout: 45000 });

    if (astRules.blockSystemModules) {
      const systemPolicy = astBuilder.locator('.policy-card', {
        hasText: 'Restringir Módulos del Sistema Operativo'
      });
      await expect(systemPolicy).toBeVisible({ timeout: 45000 });
      const policyCheckbox = systemPolicy.locator('input.policy-checkbox');
      await expect(policyCheckbox).not.toBeChecked();
      await policyCheckbox.check();
      await expect(policyCheckbox).toBeChecked();
    }

    if (astRules.prohibitedPatterns) {
      await astBuilder.locator('#rule-pattern').fill(astRules.prohibitedPatterns);
      await astBuilder
        .locator('#rule-msg')
        .fill('El uso de estos módulos o funciones no está permitido en este ejercicio.');
      await astBuilder.locator('button.btn-primary', { hasText: 'Prohibir' }).click();

      const expectedPatterns = astRules.prohibitedPatterns
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const patternCodes = astBuilder.locator('.rules-list .rule-item .pattern-code');
      await expect(patternCodes).toHaveCount(expectedPatterns.length, { timeout: 45000 });
      await expect(patternCodes).toHaveText(expectedPatterns, { timeout: 45000 });
    }
  }

  // Publicar: el botón de la cabecera abre el preflight o la confirmación,
  // según haya avisos o no. Los dos modales publican con el mismo botón.
  await teacherPage.locator('.publish-btn').click();
  const publishNowBtn = teacherPage
    .locator('preflight-modal button, confirm-modal button', { hasText: 'Publicar ahora' })
    .first();
  await expect(publishNowBtn).toBeVisible({ timeout: 45000 });

  // El preflight deja el botón deshabilitado hasta aceptar los avisos.
  const acceptWarnings = teacherPage.locator('preflight-modal .accept-row input[type="checkbox"]');
  if (await acceptWarnings.isVisible().catch(() => false)) {
    await acceptWarnings.check();
  }
  await expect(publishNowBtn).toBeEnabled({ timeout: 45000 });

  const [publishResp] = await Promise.all([
    teacherPage.waitForResponse(
      (r) => r.url().includes('/publish') && r.request().method() === 'POST'
    ),
    publishNowBtn.click()
  ]);
  if (!publishResp.ok()) {
    throw new Error(`La publicación falló con status ${publishResp.status()}`);
  }

  const matchExId = publishResp.url().match(/\/api\/v1\/exercises\/([^/]+)\/publish/);
  const exerciseId = matchExId ? matchExId[1] : '';
  if (!exerciseId) {
    throw new Error(`No se pudo obtener el exerciseId de ${publishResp.url()}`);
  }
  await expect(teacherPage.locator('.published-banner')).toBeVisible({ timeout: 45000 });

  return exerciseId;
}

