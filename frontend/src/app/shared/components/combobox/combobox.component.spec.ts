import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ComboboxComponent, ComboboxOption } from './combobox.component';

describe('ComboboxComponent', () => {
  let component: ComboboxComponent;
  let fixture: ComponentFixture<ComboboxComponent>;

  const mockOptions: ComboboxOption[] = [
    { id: '1', label: 'python:3.12-slim', value: 'python:3.12-slim', group: 'Oficial' },
    { id: '2', label: 'python:3.11-slim', value: 'python:3.11-slim', group: 'Oficial' },
    { id: '3', label: 'node:20-alpine', value: 'node:20-alpine', group: 'Oficial' },
    { id: '4', label: 'golang:1.22-bookworm', value: 'golang:1.22-bookworm', group: 'Oficial' },
    { id: '5', label: 'gcc:13.2-bookworm', value: 'gcc:13.2-bookworm', group: 'Oficial' },
    { id: '6', label: 'eclipse-temurin:21-alpine', value: 'eclipse-temurin:21-alpine', group: 'Oficial' },
    { id: '7', label: 'postgres:16-alpine', value: 'postgres:16-alpine', group: 'Oficial' },
    { id: '8', label: 'redis:7-alpine', value: 'redis:7-alpine', group: 'Oficial' },
    { id: '9', label: 'rust:1.80-slim', value: 'rust:1.80-slim', group: 'Oficial' },
    { id: '10', label: 'local/custom:latest', value: 'local/custom:latest', group: 'Local' }
  ];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ComboboxComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(ComboboxComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('options', mockOptions);
    fixture.detectChanges();
  });

  it('debe crearse correctamente con input combobox accesible', () => {
    expect(component).toBeTruthy();
    const input = fixture.nativeElement.querySelector('input[role="combobox"]');
    expect(input).toBeTruthy();
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('muestra el icono de búsqueda por defecto y permite ocultarlo', () => {
    expect(fixture.nativeElement.querySelector('.search-icon')).not.toBeNull();

    fixture.componentRef.setInput('showSearchIcon', false);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.search-icon')).toBeNull();
  });

  it('debe acotar las opciones visibles al máximo configurado (por defecto 8)', () => {
    component.isOpen.set(true);
    fixture.detectChanges();

    expect(component.filteredOptions().length).toBe(8);
    const renderedOptions = fixture.nativeElement.querySelectorAll('.option-item');
    expect(renderedOptions.length).toBe(8);
  });

  it('debe mostrar el conteo total en la cabecera del listbox', () => {
    fixture.componentRef.setInput('totalAvailableCount', 10);
    component.isOpen.set(true);
    fixture.detectChanges();

    const header = fixture.nativeElement.querySelector('.header-count');
    expect(header.textContent).toContain('10 disponibles; escriba para filtrar');
  });

  it('debe filtrar en tiempo real al escribir', () => {
    component.isOpen.set(true);
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input[role="combobox"]');
    input.value = 'python';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    expect(component.filteredOptions().length).toBe(2);
    expect(component.filteredOptions()[0].label).toBe('python:3.12-slim');
  });

  it('debe navegar opciones con ArrowDown y seleccionar con Enter', () => {
    component.isOpen.set(true);
    fixture.detectChanges();

    let selected: ComboboxOption | null = null;
    component.optionSelected.subscribe((opt) => (selected = opt));

    const input = fixture.nativeElement.querySelector('input');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(component.activeFlatIndex()).toBe(0);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(component.activeFlatIndex()).toBe(1);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();

    expect(selected).toBeTruthy();
    expect(selected!.label).toBe('python:3.11-slim');
    expect(component.isOpen()).toBe(false);
  });

  it('debe cerrar el listbox con la tecla Escape', () => {
    component.isOpen.set(true);
    fixture.detectChanges();

    const input = fixture.nativeElement.querySelector('input');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();

    expect(component.isOpen()).toBe(false);
  });

  it('debe cerrar el listbox al hacer clic fuera del componente', () => {
    component.isOpen.set(true);
    fixture.detectChanges();
    expect(component.isOpen()).toBe(true);

    // Clic fuera del elemento nativo del combobox
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    expect(component.isOpen()).toBe(false);
  });

  it('debe mostrar el botón para cargar más opciones y expandir la cota progresiva', () => {
    component.isOpen.set(true);
    fixture.detectChanges();

    expect(component.filteredOptions().length).toBe(8);
    expect(component.hasMoreOptions()).toBe(true);

    const moreBtn = fixture.nativeElement.querySelector('.btn-combobox-more');
    expect(moreBtn).toBeTruthy();
    expect(moreBtn.textContent).toContain('Mostrar más (2 restantes)');

    moreBtn.click();
    fixture.detectChanges();

    expect(component.filteredOptions().length).toBe(10);
    expect(component.hasMoreOptions()).toBe(false);
  });

  it('debe filtrar por chip de grupo cuando hay múltiples grupos disponibles', () => {
    component.isOpen.set(true);
    fixture.detectChanges();

    const chips = fixture.nativeElement.querySelectorAll('.group-chip');
    expect(chips.length).toBe(3); // Todas, Oficial, Local

    // Clic en el chip "Local"
    chips[2].click();
    fixture.detectChanges();

    expect(component.selectedGroupFilter()).toBe('Local');
    expect(component.filteredOptions().length).toBe(1);
    expect(component.filteredOptions()[0].label).toBe('local/custom:latest');
  });

  it('debe filtrar en tiempo real al tipear en el input nativo y mostrar mensaje si no hay coincidencias', () => {
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = 'sdklfjdslkjflsdjfl';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(component.isOpen()).toBe(true);
    expect(component.filteredOptions().length).toBe(0);
    expect(component.headerCountText()).toContain('0 de 0 mostradas; escriba para filtrar');

    const emptyMsg = fixture.nativeElement.querySelector('.no-options-message');
    expect(emptyMsg).toBeTruthy();
    expect(emptyMsg.textContent).toContain('No se encontraron opciones');
  });

  it('debe mostrar todas las opciones cuando value coincide exactamente con una opción seleccionada', () => {
    fixture.componentRef.setInput('value', 'python:3.12-slim');
    component.isOpen.set(true);
    fixture.detectChanges();

    // Al no haber tipeado búsqueda y estar seleccionada una opción válida, se muestran todas
    expect(component.filteredOptions().length).toBe(8);
    expect(component.headerCountText()).toContain('disponibles; escriba para filtrar');
    expect(component.isOptionSelected(mockOptions[0])).toBe(true);
  });

  it('debe resolver la etiqueta visible a partir del value seleccionado cuando son diferentes', () => {
    const filterOptions: ComboboxOption[] = [
      { id: 'all', label: 'Todos', value: 'all' },
      { id: '1', label: 'Python 3.12', value: 'python' }
    ];
    fixture.componentRef.setInput('options', filterOptions);
    fixture.componentRef.setInput('value', 'all');
    fixture.detectChanges();

    expect(component.displayValue()).toBe('Todos');
  });

  it('debe mostrar el botón de limpiar cuando allowClear es true y hay un valor seleccionado', () => {
    fixture.componentRef.setInput('allowClear', true);
    fixture.componentRef.setInput('value', 'python:3.12-slim');
    fixture.detectChanges();

    const clearBtn = fixture.nativeElement.querySelector('.clear-btn');
    expect(clearBtn).toBeTruthy();
  });

  it('no debe mostrar el botón de limpiar cuando no hay valor seleccionado o allowClear es false', () => {
    fixture.componentRef.setInput('allowClear', false);
    fixture.componentRef.setInput('value', 'python:3.12-slim');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.clear-btn')).toBeNull();

    fixture.componentRef.setInput('allowClear', true);
    fixture.componentRef.setInput('value', '');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.clear-btn')).toBeNull();
  });

  it('al pulsar el botón de limpiar debe emitir valueChange vacío y evento cleared', () => {
    fixture.componentRef.setInput('allowClear', true);
    fixture.componentRef.setInput('value', 'python:3.12-slim');
    fixture.detectChanges();

    let emittedVal: string | null = null;
    let clearedCalled = false;
    component.valueChange.subscribe(val => (emittedVal = val));
    component.cleared.subscribe(() => (clearedCalled = true));

    const clearBtn = fixture.nativeElement.querySelector('.clear-btn') as HTMLButtonElement;
    clearBtn.click();
    fixture.detectChanges();

    expect(emittedVal).toBe('');
    expect(clearedCalled).toBe(true);
  });

  it('al vaciar manualmente el input con Backspace debe emitir cleared', () => {
    fixture.componentRef.setInput('value', 'python');
    fixture.detectChanges();

    let clearedCalled = false;
    component.cleared.subscribe(() => (clearedCalled = true));

    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(clearedCalled).toBe(true);
  });
});
