// =============================================================================
// Original Vector Studio — Frontend TypeScript Definitions
// =============================================================================

export type VectorArchetype = "icon" | "logo" | "mascot" | "pattern" | "background"

export type AiProviderId = "gemini" | "openrouter"

export type ExportFormat = "svg" | "eps" | "pdf"

export type EpsProfile = "microstock-strict" | "editable-compatibility"

export interface DocumentSpec {
  title: string
  width: number
  height: number
  unit: string
  background: string
  archetype: VectorArchetype
  style_id: string
  palette: string[]
  design_plan?: string | null
}

export interface GradientStop {
  offset: number
  color: string
  opacity: number
}

export interface GradientDef {
  id: string
  kind: "linear" | "radial"
  angle_deg: number
  stops: GradientStop[]
}

export interface StrokeSpec {
  color: string
  width: number
  cap: "round" | "butt" | "square"
  join: "round" | "miter" | "bevel"
  dash: number[]
}

export interface ObjectTransform {
  translate_x: number
  translate_y: number
  rotate_deg: number
  scale_x: number
  scale_y: number
  origin_x?: number | null
  origin_y?: number | null
}

export interface RadialRepeat {
  count: number
  center_x: number
  center_y: number
  start_angle_deg: number
}

export interface GridRepeat {
  rows: number
  cols: number
  step_x: number
  step_y: number
}

export interface ObjectModifiers {
  mirror_x?: number | null
  mirror_y?: number | null
  radial_repeat?: RadialRepeat | null
  grid_repeat?: GridRepeat | null
}

export interface Point2D {
  x: number
  y: number
}

export interface SplineAnchor {
  x: number
  y: number
  sharp?: boolean
}

export type SceneObject = {
  id: string
  name: string
  visible: boolean
  locked: boolean
  type:
    | "rect"
    | "circle"
    | "ellipse"
    | "line"
    | "polygon"
    | "polyline"
    | "star"
    | "smooth_spline"
    | "path"
    | "boolean"
    | "group"
  fill: string
  stroke?: StrokeSpec | null
  opacity: number
  transform: ObjectTransform
  modifiers: ObjectModifiers
  // Variant properties
  x?: number
  y?: number
  width?: number
  height?: number
  rx?: number
  ry?: number
  cx?: number
  cy?: number
  r?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  points?: Array<Point2D | SplineAnchor> | number
  corner_radius?: number
  outer_r?: number
  inner_r?: number
  rotation_deg?: number
  closed?: boolean
  tension?: number
  d?: string
  op?: "union" | "subtract" | "intersect" | "exclude"
  operands?: SceneObject[]
  children?: SceneObject[]
  clip_to_first?: boolean
}

export interface SceneLayer {
  id: string
  name: string
  role?: string | null
  visible: boolean
  locked: boolean
  opacity: number
  objects: SceneObject[]
}

export interface SceneIrDocument {
  document: DocumentSpec
  defs: {
    gradients: GradientDef[]
  }
  layers: SceneLayer[]
}

export interface BBox {
  x: number
  y: number
  width: number
  height: number
}

export interface QcIssue {
  code: string
  severity: "pass" | "info" | "warning" | "error"
  message: string
  target_id?: string | null
  suggestion: string
}

export interface VectorQcReport {
  passed: boolean
  microstock_eps_ready: boolean
  score: number
  summary: string
  layer_count: number
  visible_shape_count: number
  total_node_count: number
  palette_count: number
  has_gradients: boolean
  has_strokes: boolean
  has_transparency: boolean
  out_of_bounds_count: number
  empty_or_invisible_count: number
  issues: QcIssue[]
}

export interface CompiledScenePayload {
  scene: SceneIrDocument
  interactive_svg: string
  object_bounds: Record<string, BBox>
  qc: VectorQcReport
}

export interface VectorStylePreset {
  id: string
  name: string
  category: string
  description: string
  shape_language: string
  stroke_policy: string
  shading_technique: string
  recommended_palette: string[]
  prompt_directives: string
  is_custom?: boolean
}

export interface ArchetypeBlueprint {
  id: VectorArchetype
  label: string
  description: string
  default_aspect_ratio: string
  layer_structure_guide: string
  geometry_rules: string
}

export interface AiModelPreset {
  provider: AiProviderId
  id: string
  label: string
  supports_vision: boolean
  badge: string
}

export interface ProviderKeyStatus {
  provider: AiProviderId
  configured: boolean
  masked_hint?: string | null
}

export interface AiWorkspacePreferences {
  active_provider: AiProviderId
  gemini_model: string
  openrouter_model: string
  auto_vision_refine: boolean
}

export interface StarterTemplateInfo {
  id: string
  name: string
  archetype: VectorArchetype
  description: string
}

export interface SavedVectorProjectMeta {
  id: string
  title: string
  prompt: string
  archetype: VectorArchetype
  style_id: string
  provider: string
  model: string
  updated_at: string
  shape_count: number
  thumbnail_data_url?: string | null
}

export interface SavedVectorProject {
  meta: SavedVectorProjectMeta
  scene: SceneIrDocument
}

export interface VectorStudioBootstrap {
  styles: VectorStylePreset[]
  archetypes: ArchetypeBlueprint[]
  models: AiModelPreset[]
  key_statuses: ProviderKeyStatus[]
  preferences: AiWorkspacePreferences
  starter_templates: StarterTemplateInfo[]
  recent_projects: SavedVectorProjectMeta[]
}

export interface ExportResult {
  format: ExportFormat
  output_path: string
  bytes_written: number
  details: string
}
