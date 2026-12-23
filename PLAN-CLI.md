# CLI de desarrollo propio: plan para Claude Code

Nombre provisional: `bolsillo`. Se cambia en un solo lugar.

## Instrucciones para Claude Code

1. Lee todo el documento y propón un plan **solo para la etapa 1**. No escribas código hasta que yo lo apruebe.
2. Este CLI vive en su propio repositorio. El proyecto de prueba es solo el primer proyecto donde lo voy a usar.
3. Haz una etapa a la vez. Al terminar cada una, detente y muéstrame cómo probarla.
4. Si la API de Strands no coincide con este documento, mandan los tipos instalados en `node_modules/@strands-agents`. Avísame de la diferencia.
5. No agregues nada de la lista "Fuera de alcance".

## Qué quiero

Un CLI mínimo, inspirado en el flujo de gentle-shell, que pueda llevar a cualquier máquina y hacer crecer a mi gusto. Para trabajo pesado ya uso gentle-shell y Claude Code; este no los reemplaza.

```
bolsillo "agregar una pantalla de presupuestos"
```

**Principio central: el flujo lo controla el código, no el prompt.** Las fases, los permisos, los límites y las aprobaciones son TypeScript normal. El modelo solo trabaja dentro de cada fase.

## El flujo

```
pedido
  → 1. CLASIFICAR   ¿frontend, backend o ambos? ¿qué hay que revisar?
  → 2. REVISAR      1 reviewer, o hasta 3 en paralelo si hay varios focos
  → 3. PROPONER     3 opciones distintas
  → [YO ELIJO]      1, 2, 3, pedir cambios o cancelar
  → 4. TAREA        se escribe tarea.md con lo que se va a hacer
  → [YO APRUEBO]
  → 5. WORKER       implementa tarea.md
  → 6. VERIFICAR    el CLI corre los comandos del proyecto; máximo 3 intentos
  → resumen y diff; el commit lo hago yo
```

"Revisar" significa entender el código existente antes de proponer. No es un code review del resultado.

| Fase | Recibe | Devuelve | Puede |
|---|---|---|---|
| Clasificar | Pedido y lista de archivos | `Clasificacion` | Nada, sin herramientas |
| Revisar | Pedido y un foco | `Hallazgo` | Listar, buscar y leer |
| Proponer | Pedido y hallazgos | `Propuestas` | Listar, buscar y leer |
| Tarea | Opción elegida y hallazgos | `tarea.md` | Nada; el CLI escribe el archivo |
| Worker | Solo `tarea.md` | Cambios en el proyecto | Leer y editar; shell con mi aprobación |
| Verificar | Comandos de la configuración | Pasa o falla, con la salida | No usa modelo |

Cada fase usa un agente nuevo con contexto limpio. Entre fases solo pasan datos validados con Zod, nunca la conversación completa.

## Etapas

### Etapa 1: revisar y proponer (empezar aquí)

Fases 1 a 4. No modifica el código del proyecto, así que puedo probarla sin riesgo en el proyecto de prueba.

Está lista cuando:

- [ ] `bolsillo "..."` clasifica, revisa, muestra 3 opciones y me deja elegir, pedir cambios o cancelar.
- [ ] Con un solo foco lanza un reviewer; con varios, hasta 3 en paralelo. Si uno falla, los demás continúan y el fallo se me muestra.
- [ ] Cada hallazgo cita archivos que existen. El CLI lo comprueba, no el modelo.
- [ ] Las 3 opciones difieren en el enfoque, no solo en detalles.
- [ ] Al elegir se genera `tarea.md`, que puedo editar a mano.
- [ ] `git status` del proyecto queda igual que antes, salvo `.bolsillo/`.
- [ ] Al terminar muestra los tokens usados por fase.
- [ ] Hay tests de todo el flujo con un modelo falso, sin gastar tokens.

**Antes de seguir:** la uso con 3 pedidos reales. Si las propuestas no me sirven, se ajustan aquí y no se pasa a la etapa 2.

### Etapa 2: worker y verificación

- [ ] `bolsillo trabajar <tarea>` ejecuta una `tarea.md` aprobada.
- [ ] Se niega a empezar si hay cambios sin commit, y trabaja en una rama nueva.
- [ ] Editar dentro del proyecto es libre. Cada comando de shell me pide aprobación.
- [ ] Después del worker, el CLI corre los comandos de verificación. Si fallan, le devuelve la salida, con 3 intentos como máximo.
- [ ] Si se agotan los intentos, se detiene y me deja la rama y el error. No declara éxito.
- [ ] Nunca hace commit, push ni borra ramas.

### Etapa 3: canvas para frontend

Solo cuando la clasificación sea frontend. Va entre "Proponer" y "Yo elijo":

1. Captura la página actual con Playwright, desde una URL local configurada.
2. Genera 3 archivos HTML autónomos con los colores, tipografías y componentes reales del proyecto.
3. Abre una página con las 3 versiones y elijo una en la terminal.
4. El HTML elegido se adjunta a `tarea.md` como referencia visual. El worker lo recrea con los componentes del proyecto, no lo copia.

Por eso `Propuestas` ya tiene 3 opciones desde la etapa 1: el canvas solo cambia cómo se muestran.

### Fuera de alcance por ahora

Interfaz de terminal elaborada, memoria entre sesiones, MCP, skills, subagentes creados por el modelo, chat libre, binario único y despliegue en AWS.

## Decisiones técnicas

- **Base:** TypeScript, Node 22 o superior, `@strands-agents/harness` y `@strands-agents/sdk`. Probado con 0.8.0 y 1.29.0. **Fijar versiones exactas**: el harness sigue en 0.x.
- **Validación:** Zod 4.
- **Terminal:** preguntas simples con una librería pequeña, como `@clack/prompts`.
- **Tests:** Vitest.
- **Distribución:** paquete npm con `bin`, para usarlo con `npx`.

```
src/
  cli.ts            argumentos y preguntas
  flujo.ts          el orden de las fases, en un solo archivo legible
  fases/            clasificar, revisar, proponer, tarea, trabajar, verificar
  herramientas/     listar, buscar, leer, editar, escribir
  esquemas.ts       contratos Zod
  agente.ts         único lugar que llama a createHarness
  config.ts
test/
  modelo-falso.ts
```

Solo `agente.ts` y `herramientas/` importan Strands. Así puedo cambiar de base sin reescribir el flujo.

### Contratos

```ts
const Clasificacion = z.object({
  area: z.enum(['frontend', 'backend', 'ambos']),
  focos: z.array(z.string()).min(1).max(3), // un reviewer por foco
})
const Hallazgo = z.object({
  resumen: z.string(),
  archivos: z.array(z.object({ ruta: z.string(), porque: z.string() })),
  convenciones: z.array(z.string()), // patrones que hay que respetar
  dudas: z.array(z.string()),
})
const Opcion = z.object({
  titulo: z.string(),
  enfoque: z.string(),
  archivos: z.array(z.string()),
  ventajas: z.array(z.string()),
  desventajas: z.array(z.string()),
  esfuerzo: z.enum(['bajo', 'medio', 'alto']),
})
const Propuestas = z.object({
  opciones: z.array(Opcion).length(3),
  recomendada: z.number().int().min(1).max(3),
  motivo: z.string(),
})
```

`tarea.md` contiene: objetivo, opción elegida, archivos a tocar, convenciones, pasos, criterios de aceptación y qué no tocar.

### Archivos en cada proyecto

```
bolsillo.config.json        se guarda en git
.bolsillo/tareas/<id>/      no se guarda en git
  hallazgos.json
  propuestas.json
  tarea.md
```

```json
{
  "modelos": { "clasificar": "...", "revisar": "...", "proponer": "...", "trabajar": "..." },
  "verificar": ["npm run lint", "npm test"],
  "limites": { "turnosRevisar": 15, "turnosTrabajar": 40 }
}
```

- Los modelos son cadenas `proveedor/nombre`, por ejemplo `anthropic/claude-sonnet-5`. Uno barato para clasificar y revisar, uno más capaz para proponer y trabajar.
- No asumas el stack del proyecto de prueba ni sus comandos: detéctalos en el repositorio y confírmalos conmigo.
- Las credenciales salen de variables de entorno o del perfil de AWS. Nunca van en la configuración ni en el paquete.

## Strands: lo que ya se comprobó

Comprobado con un modelo falso (1, 2, 4 y 5) o leyendo el código del paquete (3 y 6). Falta probarlo con un modelo real:

1. **Sin configurar aprobaciones, todas las herramientas se ejecutan.**
2. **`interventions: 'ask'` por sí solo no pregunta en la terminal.** El agente se detiene con `stopReason: 'interrupt'`. Para preguntar hay que pasar un `HumanInTheLoop` con la función `ask`.
3. **La herramienta `read` incluida no está limitada al proyecto.** Acepta cualquier ruta absoluta, y `write` y `edit` validan las rutas igual. Tampoco hay una herramienta para listar o buscar sin shell. Por eso las herramientas son propias.
4. **Una respuesta estructurada correcta puede terminar con `stopReason: 'toolUse'`.** Valida `structuredOutput`, no esperes `endTurn`.
5. **`limits: { turns }` corta el bucle** y devuelve `stopReason: 'limitTurns'`. Trátalo como fallo de la fase.
6. El harness activa por defecto sesión y memoria, que escriben en `.agent/`. Hay que apagarlas.

### Creación del agente

```ts
import { createHarness } from '@strands-agents/harness'
import type { ToolList } from '@strands-agents/sdk'

export const crearAgente = (model: string, instructions: string, tools: ToolList) =>
  createHarness({
    model, instructions, tools,
    builtinTools: [],
    session: false, memory: false, skills: false,
    backgroundTasks: false, contextManager: false,
    printer: false,
  })

const r = await agente.invoke(prompt, {
  structuredOutputSchema: Hallazgo,
  limits: { turns: 15 },
})
const hallazgo = Hallazgo.parse(r.structuredOutput)
```

En la etapa 2, revisa si conviene reactivar `contextManager` para el worker, porque sus sesiones son más largas.

### Herramientas de lectura

```ts
async function dentro(raiz: string, ruta: string) {
  const base = await realpath(raiz)
  const real = await realpath(resolve(base, ruta)) // resuelve enlaces simbólicos
  const rel = relative(base, real)
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Ruta fuera del proyecto')
  return real
}
// listar: git ls-files --cached --others --exclude-standard
// buscar: git grep -n -F --untracked -e <texto>   (código de salida 1 = sin resultados)
// leer:   readFile(await dentro(raiz, ruta))
```

- Usa `execFile` con argumentos separados, nunca una cadena de shell.
- `leer` solo acepta archivos que aparezcan en `listar`, y rechaza `.env*` y claves aunque estén en git.
- Limita el tamaño de cada resultado.
- Al crear un archivo nuevo `realpath` falla, porque aún no existe: valida la carpeta existente más cercana.

### Aprobación de la shell (etapa 2)

```ts
import { HumanInTheLoop } from '@strands-agents/sdk/vended-interventions/hitl'

const interventions = new HumanInTheLoop({
  allowedTools: ['listar', 'buscar', 'leer', 'editar', 'escribir'],
  ask: async (pregunta) => ((await confirmar(pregunta)) ? 'y' : 'n'),
})
```

Un comando aprobado corre con mis permisos y puede salir del proyecto. La aprobación es la única barrera, así que debe mostrar el comando completo.

## Primera prueba real

En el proyecto de prueba: `bolsillo "agregar una pantalla nueva de <la que yo indique>"`.

Resultado esperado: reconoce que es frontend, encuentra las pantallas parecidas y sus convenciones, y me da 3 enfoques que yo aceptaría discutir.
