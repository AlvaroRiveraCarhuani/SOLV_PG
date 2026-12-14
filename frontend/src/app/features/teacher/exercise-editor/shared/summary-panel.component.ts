import { Component, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  LucideClock,
  LucideCpu,
  LucideAlertTriangle,
  LucideAlertCircle,
  LucideLayers,
  LucideCheck
} from '@lucide/angular';
import { MachineDataDirective } from '@shared/directives/machine-data.directive';
import { EnvironmentLabelPipe } from '@shared/pipes/environment-label.pipe';
import { ExerciseEditorStore } from '../exercise-editor.store';

@Component({
  selector: 'summary-panel',
  standalone: true,
  imports: [
    CommonModule,
    LucideClock,
    LucideCpu,
    LucideAlertTriangle,
    LucideAlertCircle,
    LucideLayers,
    LucideCheck,
    MachineDataDirective,
    EnvironmentLabelPipe
  ],
  template: `

    <aside class="summary-card" aria-label="Resumen de la práctica">
      <div class="summary-header">
        <div class="header-badge">
          <svg lucideLayers class="badge-icon"></svg>
          <span class="summary-title">Resumen</span>
        </div>
        <span class="status-pill" [class.published]="store.status() === 'published'">
          {{ store.status() === 'published' ? 'Publicada' : 'Borrador' }}
        </span>
      </div>

      <!-- Sección: Configuración General -->
      <div class="summary-section">
        <h4 class="section-heading">Configuración General</h4>
        <div class="summary-row">
          <span class="row-label">Modalidad:</span>
          <span class="row-value truncate">{{ store.metadata().environment_type | environmentLabel }}</span>
        </div>
        <div class="summary-row">
          <span class="row-label">Propósito:</span>
          <span class="row-value">{{ store.metadata().purpose === 'exam' ? 'Examen' : 'Clase regular' }}</span>
        </div>
        @if (store.metadata().purpose === 'exam' && store.metadata().environment_type === 'JUEZ_EFIMERO' && store.metadata().per_student_seed) {
          <div class="summary-row highlight">
            <span class="row-label">Anti-copia (variantes):</span>
            <span class="row-value seed-badge">Activada</span>
          </div>
        }
        <div class="summary-row">
          <span class="row-label">Dificultad:</span>
          <span class="row-value difficulty-tag" [class]="store.metadata().difficulty || 'none'">
            {{ store.metadata().difficulty ? (store.metadata().difficulty | titlecase) : 'Sin definir' }}
          </span>
        </div>
      </div>

      <!-- Sección: Recursos y Límites (solo evaluación automática) -->
      @if (store.metadata().environment_type !== 'IDE_PERSISTENTE') {
      <div class="summary-section">
        <h4 class="section-heading">Recursos de ejecución</h4>
        <div class="metrics-grid">
          <div class="metric-box">
            <div class="metric-header">
              <svg lucideClock class="metric-icon"></svg>
              <span class="metric-label">Tiempo (por caso)</span>
            </div>
            @if (store.metadata().time_limit_ms > 0) {
              <span class="metric-val font-mono" machineData>{{ store.metadata().time_limit_ms }} ms</span>
            } @else {
              <span class="metric-val">Por defecto</span>
            }
          </div>
          <div class="metric-box">
            <div class="metric-header">
              <svg lucideCpu class="metric-icon"></svg>
              <span class="metric-label">RAM máxima</span>
            </div>
            <span class="metric-val font-mono" machineData>{{ store.metadata().memory_limit_mb }} MB</span>
          </div>
        </div>
      </div>
      }

      <!-- Sección: Evaluación Según Modalidad -->
      @if (store.metadata().environment_type === 'IDE_PERSISTENTE') {
        <div class="summary-section">
          <h4 class="section-heading">Evaluación de Laboratorio (Rúbrica)</h4>
          <div class="summary-row">
            <span class="row-label">Criterios:</span>
            <span class="row-value font-mono" machineData>{{ store.rubric()?.criteria?.length || 0 }}</span>
          </div>
          <div class="summary-row">
            <span class="row-label">Ponderación:</span>
            <span class="row-value font-mono" machineData>{{ totalRubricWeight() }}% / 100%</span>
          </div>
          <div class="summary-row">
            <span class="row-label">Entorno:</span>
            <span class="row-value truncate" machineData>{{ store.metadata().template?.name || store.metadata().template_id || 'Sin asignar' }}</span>
          </div>
          @if (store.metadata().due_date) {
            <div class="summary-row">
              <span class="row-label">Entrega:</span>
              <span class="row-value font-mono" machineData>{{ store.metadata().due_date | slice:0:10 }}</span>
            </div>
          }
        </div>
      } @else {
        <!-- Sección: Casos de Prueba (Juez Virtual) -->
        <div class="summary-section">
          <h4 class="section-heading">Casos de Prueba ({{ store.totalCasesCount() }})</h4>

          <div class="case-breakdown">
            <div class="case-chip example">
              <span class="chip-dot"></span>
              <span class="chip-label">Ejemplo:</span>
              <span class="chip-count font-mono" machineData>{{ store.exampleCasesCount() }}</span>
            </div>
            <div class="case-chip public">
              <span class="chip-dot"></span>
              <span class="chip-label">Público:</span>
              <span class="chip-count font-mono" machineData>{{ store.publicCasesCount() }}</span>
            </div>
            <div class="case-chip hidden">
              <span class="chip-dot"></span>
              <span class="chip-label">Oculto:</span>
              <span class="chip-count font-mono" machineData>{{ store.hiddenCasesCount() }}</span>
            </div>
          </div>

          <div class="weight-distribution">
            <div class="weight-row">
              <span class="weight-label">Peso visible / oculto:</span>
              <span class="weight-val font-mono" machineData>
                {{ store.visibleWeight() | number:'1.0-1' }} pts / {{ store.hiddenWeight() | number:'1.0-1' }} pts
              </span>
            </div>
            <div class="weight-bar-track">
              @if (store.totalWeight() > 0) {
                <div
                  class="weight-bar-visible"
                  [style.width.%]="(store.visibleWeight() / store.totalWeight()) * 100"
                  title="Peso visible"
                ></div>
                <div
                  class="weight-bar-hidden"
                  [style.width.%]="(store.hiddenWeight() / store.totalWeight()) * 100"
                  title="Peso oculto"
                ></div>
              } @else {
                <div class="weight-bar-empty"></div>
              }
            </div>
          </div>
        </div>
      }


      <!-- Sección: Requisitos Obligatorios del Paso (Pasos 1 y 2) -->
      @if (store.currentStep() < 3 && contextualErrors().length > 0) {
        <div class="summary-section errors-box">
          <h4 class="section-heading error-heading">
            <svg lucideAlertCircle class="error-icon"></svg>
            Requisitos obligatorios
          </h4>
          <ul class="error-list">
            @for (err of contextualErrors(); track $index) {
              <li class="error-item">{{ err }}</li>
            }
          </ul>
        </div>
      }

      <!-- Sección: Advertencias & Sugerencias Contextuales (Pasos 1 y 2) -->
      @if (store.currentStep() < 3 && contextualWarnings().length > 0) {
        <div class="summary-section warnings-box">
          <h4 class="section-heading warning-heading">
            <svg lucideAlertTriangle class="warning-icon"></svg>
            Sugerencias pedagógicas
          </h4>
          <ul class="warning-list">
            @for (warn of contextualWarnings(); track $index) {
              <li class="warning-item">{{ warn }}</li>
            }
          </ul>
        </div>
      }

      <!-- Estado de los requisitos del paso actual (Pasos 1 y 2) -->
      @if (store.currentStep() < 3 && contextualErrors().length === 0 && contextualWarnings().length === 0) {
        <div class="summary-section step-status-box valid-status">
          <div class="status-header">
            <svg lucideCheck class="status-icon-valid"></svg>
            <span class="status-title">Requisitos obligatorios al día</span>
          </div>
          <p class="status-desc">
            La auditoría integral de calidad y pre-vuelo se evalúa en el Paso 3 antes de publicar.
          </p>
        </div>
      }

      <!-- Sección: Radiografía de Calidad (Paso 3) -->
      @if (store.currentStep() === 3) {
        <div class="summary-section health-audit-box">
          <h4 class="section-heading">Auditoría Previa</h4>
          <div class="summary-row">
            <span class="row-label">Bloqueantes:</span>
            <span
              class="row-value font-mono"
              [class.error-val]="blockersCount() > 0"
              [class.valid-val]="blockersCount() === 0"
              machineData
            >
              {{ blockersCount() }} pendiente{{ blockersCount() === 1 ? '' : 's' }}
            </span>
          </div>
          <div class="summary-row">
            <span class="row-label">Recomendaciones:</span>
            <span
              class="row-value font-mono"
              [class.warning-val]="warningsCount() > 0"
              machineData
            >
              {{ warningsCount() }}
            </span>
          </div>
          <div class="summary-row">
            <span class="row-label">Solución oficial:</span>
            <span class="row-value" [class.valid-val]="hasReferenceSolution()">
              {{ hasReferenceSolution() ? 'Registrada' : 'Sin registrar' }}
            </span>
          </div>
          <div class="summary-row">
            <span class="row-label">Reglas didácticas:</span>
            <span class="row-value font-mono" machineData>
              {{ store.astRules().custom_rules?.length || 0 }} activa{{ (store.astRules().custom_rules?.length || 0) === 1 ? '' : 's' }}
            </span>
          </div>
        </div>
      }
    </aside>
  `,
  styleUrl: './summary-panel.component.scss'
})
export class SummaryPanelComponent {
  readonly store = inject(ExerciseEditorStore);

  readonly totalRubricWeight = computed(() => {
    const rub = this.store.rubric();
    if (!rub || !rub.criteria) return 0;
    return rub.criteria.reduce((sum, c) => sum + (c.weight || 0), 0);
  });

  readonly contextualErrors = computed<string[]>(() => {
    const step = this.store.currentStep();
    if (step === 1) {
      return this.store.touchedStep1Errors();
    }
    if (step === 2) {
      return this.store.touchedStep2Errors();
    }
    return [];
  });

  readonly contextualWarnings = computed<string[]>(() => {
    const step = this.store.currentStep();
    if (step === 1) {
      return this.store.step1Validation().warnings;
    }
    if (step === 2) {
      return this.store.step2Validation().warnings;
    }
    return [];
  });

  readonly blockersCount = computed<number>(() => {
    return this.store.checklistReport()?.blockers?.length || 0;
  });

  readonly warningsCount = computed<number>(() => {
    return this.store.checklistReport()?.warnings?.length || 0;
  });

  readonly hasReferenceSolution = computed<boolean>(() => {
    return !!this.store.referenceSolution()?.trim();
  });
}

