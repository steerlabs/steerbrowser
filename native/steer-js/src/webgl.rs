#![allow(dead_code, clippy::too_many_arguments)]

use std::collections::{BTreeMap, HashMap, VecDeque};

use crate::canvas::{
    CanvasClipPolygon, CanvasCompositeOperation, CanvasPaintSpec, CanvasStore, CanvasTextStyle,
    CanvasTransform,
};
use naga::front::glsl::{Frontend as NagaFrontend, Options as NagaOptions};
use naga::front::Typifier as NagaTypifier;
use naga::proc::ResolveContext as NagaResolveContext;
use naga::valid::{
    Capabilities as NagaCapabilities, ValidationFlags as NagaValidationFlags,
    Validator as NagaValidator,
};
use naga::{
    AddressSpace as NagaAddressSpace, BinaryOperator as NagaBinaryOperator, Binding as NagaBinding,
    BuiltIn as NagaBuiltIn, Expression as NagaExpression, Function as NagaFunction,
    FunctionArgument as NagaFunctionArgument, GlobalVariable as NagaGlobalVariable,
    Handle as NagaHandle, Literal as NagaLiteral, LocalVariable as NagaLocalVariable,
    MathFunction as NagaMathFunction, Module as NagaModule,
    RelationalFunction as NagaRelationalFunction, ScalarKind as NagaScalarKind,
    ShaderStage as NagaShaderStage, Statement as NagaStatement,
    SwizzleComponent as NagaSwizzleComponent, Type as NagaType, TypeInner as NagaTypeInner,
    UnaryOperator as NagaUnaryOperator,
};
use serde::Serialize;
use steer_font::FontStyle;

const NO_ERROR: u32 = 0;
const INVALID_ENUM: u32 = 0x0500;
const INVALID_VALUE: u32 = 0x0501;
const INVALID_OPERATION: u32 = 0x0502;
const DEPTH_BUFFER_BIT: u32 = 0x0000_0100;
const STENCIL_BUFFER_BIT: u32 = 0x0000_0400;
const COLOR_BUFFER_BIT: u32 = 0x0000_4000;

const POINTS: u32 = 0x0000;
const LINES: u32 = 0x0001;
const LINE_LOOP: u32 = 0x0002;
const LINE_STRIP: u32 = 0x0003;
const TRIANGLES: u32 = 0x0004;
const TRIANGLE_STRIP: u32 = 0x0005;
const TRIANGLE_FAN: u32 = 0x0006;

const ZERO: u32 = 0;
const ONE: u32 = 1;
const SRC_COLOR: u32 = 0x0300;
const ONE_MINUS_SRC_COLOR: u32 = 0x0301;
const SRC_ALPHA: u32 = 0x0302;
const ONE_MINUS_SRC_ALPHA: u32 = 0x0303;
const DST_ALPHA: u32 = 0x0304;
const ONE_MINUS_DST_ALPHA: u32 = 0x0305;
const DST_COLOR: u32 = 0x0306;
const ONE_MINUS_DST_COLOR: u32 = 0x0307;
const SRC_ALPHA_SATURATE: u32 = 0x0308;
const FUNC_ADD: u32 = 0x8006;
const FUNC_SUBTRACT: u32 = 0x800A;
const FUNC_REVERSE_SUBTRACT: u32 = 0x800B;

const NEVER: u32 = 0x0200;
const LESS: u32 = 0x0201;
const EQUAL: u32 = 0x0202;
const LEQUAL: u32 = 0x0203;
const GREATER: u32 = 0x0204;
const NOTEQUAL: u32 = 0x0205;
const GEQUAL: u32 = 0x0206;
const ALWAYS: u32 = 0x0207;

const FLOAT: u32 = 0x1406;
const BYTE: u32 = 0x1400;
const UNSIGNED_BYTE: u32 = 0x1401;
const SHORT: u32 = 0x1402;
const UNSIGNED_SHORT: u32 = 0x1403;
const INT: u32 = 0x1404;
const UNSIGNED_INT: u32 = 0x1405;

const ARRAY_BUFFER: u32 = 0x8892;
const ELEMENT_ARRAY_BUFFER: u32 = 0x8893;

const TEXTURE_2D: u32 = 0x0DE1;
const TEXTURE0: u32 = 0x84C0;
const TEXTURE_MIN_FILTER: u32 = 0x2801;
const TEXTURE_MAG_FILTER: u32 = 0x2800;
const TEXTURE_WRAP_S: u32 = 0x2802;
const TEXTURE_WRAP_T: u32 = 0x2803;
const NEAREST: u32 = 0x2600;
const LINEAR: u32 = 0x2601;
const NEAREST_MIPMAP_NEAREST: u32 = 0x2700;
const LINEAR_MIPMAP_NEAREST: u32 = 0x2701;
const NEAREST_MIPMAP_LINEAR: u32 = 0x2702;
const LINEAR_MIPMAP_LINEAR: u32 = 0x2703;
const CLAMP_TO_EDGE: u32 = 0x812F;
const REPEAT: u32 = 0x2901;
const MIRRORED_REPEAT: u32 = 0x8370;

const VERTEX_SHADER: u32 = 0x8B31;
const FRAGMENT_SHADER: u32 = 0x8B30;
const COMPILE_STATUS: u32 = 0x8B81;
const LINK_STATUS: u32 = 0x8B82;
const SHADER_TYPE: u32 = 0x8B4F;
const DELETE_STATUS: u32 = 0x8B80;

const FRAMEBUFFER: u32 = 0x8D40;
const FRAMEBUFFER_COMPLETE: u32 = 0x8CD5;
const COLOR_ATTACHMENT0: u32 = 0x8CE0;

const BACK: u32 = 0x0405;
const FRONT: u32 = 0x0404;
const FRONT_AND_BACK: u32 = 0x0408;
const CCW: u32 = 0x0901;
const CW: u32 = 0x0900;
const KEEP: u32 = 0x1E00;
const REPLACE: u32 = 0x1E01;
const INCR: u32 = 0x1E02;
const DECR: u32 = 0x1E03;
const INVERT: u32 = 0x150A;
const INCR_WRAP: u32 = 0x8507;
const DECR_WRAP: u32 = 0x8508;

const BLEND: u32 = 0x0BE2;
const CULL_FACE: u32 = 0x0B44;
const DITHER: u32 = 0x0BD0;
const STENCIL_TEST: u32 = 0x0B90;
const DEPTH_TEST: u32 = 0x0B71;
const SCISSOR_TEST: u32 = 0x0C11;
const POLYGON_OFFSET_FILL: u32 = 0x8037;
const SAMPLE_ALPHA_TO_COVERAGE: u32 = 0x809E;
const SAMPLE_COVERAGE: u32 = 0x80A0;

#[derive(Default)]
pub struct WebGlStore {
    contexts: HashMap<u32, WebGlState>,
}

pub struct WebGlState {
    pub framebuffer: Vec<u8>,
    pub depth_buffer: Vec<f32>,
    pub stencil_buffer: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub webgl2: bool,
    pub clear_color: [f32; 4],
    pub clear_depth: f32,
    pub clear_stencil: i32,
    pub viewport: [i32; 4],
    pub scissor: [i32; 4],
    pub depth_test: bool,
    pub depth_func: u32,
    pub depth_mask: bool,
    pub blend: bool,
    pub blend_src_rgb: u32,
    pub blend_dst_rgb: u32,
    pub blend_src_alpha: u32,
    pub blend_dst_alpha: u32,
    pub blend_equation_rgb: u32,
    pub blend_equation_alpha: u32,
    pub cull_face: bool,
    pub cull_face_mode: u32,
    pub front_face: u32,
    pub stencil_test: bool,
    pub stencil_front: StencilFaceState,
    pub stencil_back: StencilFaceState,
    pub scissor_test: bool,
    pub color_mask: [bool; 4],
    pub polygon_offset_fill: bool,
    pub polygon_offset_factor: f32,
    pub polygon_offset_units: f32,
    pub line_width: f32,
    pub unpack_flip_y: bool,
    pub unpack_premultiply_alpha: bool,
    pub pack_alignment: i32,
    pub unpack_alignment: i32,
    pub buffers: HashMap<u32, BufferObject>,
    pub textures: HashMap<u32, TextureObject>,
    pub shaders: HashMap<u32, ShaderObject>,
    pub programs: HashMap<u32, ProgramObject>,
    pub framebuffers_obj: HashMap<u32, FramebufferObject>,
    pub renderbuffers: HashMap<u32, RenderbufferObject>,
    pub vertex_arrays: HashMap<u32, VertexArrayObject>,
    pub default_vertex_array: VertexArrayObject,
    pub current_program: u32,
    pub bound_array_buffer: u32,
    pub active_texture_unit: u32,
    pub texture_units: Vec<TextureUnitState>,
    pub bound_vertex_array: u32,
    pub bound_framebuffer: u32,
    pub bound_renderbuffer: u32,
    pub errors: VecDeque<u32>,
}

#[derive(Clone, Debug, Default)]
pub struct BufferObject {
    pub data: Vec<u8>,
    pub target: u32,
    pub usage: u32,
}

#[derive(Clone, Debug)]
pub struct ShaderObject {
    pub shader_type: u32,
    pub source: String,
    pub compiled: bool,
    pub info_log: String,
    pub declarations: ShaderDeclarations,
    pub module: Option<NagaModule>,
    pub normalized_source: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct ProgramObject {
    pub vertex_shader: u32,
    pub fragment_shader: u32,
    pub attached_shaders: Vec<u32>,
    pub linked: bool,
    pub info_log: String,
    pub attributes: Vec<AttributeInfo>,
    pub attribute_locations: HashMap<String, i32>,
    pub uniforms: Vec<UniformInfo>,
    pub uniform_lookup: HashMap<String, UniformInfo>,
    pub uniform_values: HashMap<String, UniformValue>,
    pub semantics: ProgramSemantics,
    pub executable: Option<ProgramExecutable>,
}

#[derive(Clone, Debug)]
pub struct TextureObject {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
    pub min_filter: u32,
    pub mag_filter: u32,
    pub wrap_s: u32,
    pub wrap_t: u32,
    pub internal_format: u32,
    pub mipmaps: Vec<TextureLevel>,
}

#[derive(Clone, Debug)]
pub struct TextureLevel {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, Default)]
pub struct FramebufferObject {
    pub color_texture: Option<u32>,
    pub width: u32,
    pub height: u32,
    pub depth_buffer: Vec<f32>,
    pub stencil_buffer: Vec<u8>,
}

#[derive(Clone, Debug, Default)]
pub struct RenderbufferObject {
    pub width: u32,
    pub height: u32,
    pub internal_format: u32,
}

#[derive(Clone, Debug, Default)]
pub struct VertexArrayObject {
    pub attributes: HashMap<u32, VertexAttribState>,
    pub element_array_buffer: u32,
}

#[derive(Clone, Debug)]
pub struct VertexAttribState {
    pub buffer_id: u32,
    pub size: i32,
    pub data_type: u32,
    pub normalized: bool,
    pub stride: i32,
    pub offset: i32,
    pub enabled: bool,
    pub current_value: [f32; 4],
}

#[derive(Clone, Debug, Default)]
pub struct TextureUnitState {
    pub bound_2d: u32,
}

#[derive(Clone, Copy, Debug)]
pub struct StencilFaceState {
    pub func: u32,
    pub reference: i32,
    pub value_mask: u32,
    pub write_mask: u32,
    pub fail_op: u32,
    pub depth_fail_op: u32,
    pub pass_op: u32,
}

impl Default for StencilFaceState {
    fn default() -> Self {
        Self {
            func: ALWAYS,
            reference: 0,
            value_mask: 0xFF,
            write_mask: 0xFF,
            fail_op: KEEP,
            depth_fail_op: KEEP,
            pass_op: KEEP,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct ShaderDeclarations {
    pub stage: ShaderStageTag,
    pub attributes: Vec<AttributeDecl>,
    pub varyings: Vec<VaryingDecl>,
    pub uniforms: Vec<UniformDecl>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ShaderStageTag {
    #[default]
    Vertex,
    Fragment,
}

#[derive(Clone, Debug)]
pub struct AttributeDecl {
    pub name: String,
    pub ty: String,
}

#[derive(Clone, Debug)]
pub struct VaryingDecl {
    pub name: String,
    pub ty: String,
}

#[derive(Clone, Debug)]
pub struct UniformDecl {
    pub name: String,
    pub ty: String,
}

#[derive(Clone, Debug)]
pub struct AttributeInfo {
    pub name: String,
    pub ty: String,
    pub location: i32,
}

#[derive(Clone, Debug)]
pub struct UniformInfo {
    pub name: String,
    pub ty: String,
}

#[derive(Clone, Debug)]
pub enum UniformValue {
    Float(Vec<f32>),
    Int(Vec<i32>),
}

#[derive(Clone, Debug, Default)]
pub struct ProgramSemantics {
    pub position_attribute: Option<String>,
    pub uv_attribute: Option<String>,
    pub color_attribute: Option<String>,
    pub point_size_uniform: Option<String>,
    pub matrix_chain: Vec<String>,
    pub sampler_uniform: Option<String>,
    pub color_uniform: Option<String>,
    pub alpha_uniform: Option<String>,
    pub explicit_constant_color: Option<[f32; 4]>,
    pub uses_texture: bool,
}

#[derive(Clone, Debug, Default)]
pub struct VertexOutputs {
    pub clip_position: [f32; 4],
    pub point_size: f32,
    pub varyings_by_location: HashMap<u32, ShaderValue>,
    pub varyings_by_name: HashMap<String, ShaderValue>,
}

#[derive(Clone, Debug)]
pub struct ProgramExecutable {
    pub vertex: ShaderExecutable,
    pub fragment: ShaderExecutable,
}

#[derive(Clone, Debug)]
pub struct ShaderExecutable {
    pub module: NagaModule,
    pub entry_point_index: usize,
}

#[derive(Clone, Debug)]
pub enum ShaderValue {
    Scalar(ShaderScalar),
    Vector(Vec<ShaderScalar>),
    Matrix {
        columns: usize,
        rows: usize,
        data: Vec<f32>,
    },
    Struct(Vec<ShaderValue>),
    Array(Vec<ShaderValue>),
    Sampler2D(usize),
    Pointer(ShaderPointer),
    Void,
}

#[derive(Clone, Debug)]
pub enum ShaderPointer {
    Global(NagaHandle<NagaGlobalVariable>),
    Local(NagaHandle<NagaLocalVariable>),
    Argument(u32),
    Access {
        base: Box<ShaderPointer>,
        index: usize,
    },
}

#[derive(Clone, Debug)]
pub enum ShaderScalar {
    Float(f32),
    Int(i32),
    UInt(u32),
    Bool(bool),
}

#[derive(Clone, Copy, Debug)]
enum FlowControl {
    None,
    Break,
    Continue,
    Return,
    Kill,
}

#[derive(Clone, Debug, Default)]
struct ShaderStageOutput {
    clip_position: Option<[f32; 4]>,
    point_size: Option<f32>,
    varyings_by_location: HashMap<u32, ShaderValue>,
    varyings_by_name: HashMap<String, ShaderValue>,
    fragment_color: Option<[f32; 4]>,
}

#[derive(Clone, Debug, Default)]
struct FragmentInputState {
    varyings_by_location: HashMap<u32, ShaderValue>,
    varyings_by_name: HashMap<String, ShaderValue>,
    frag_coord: [f32; 4],
    point_coord: [f32; 2],
    front_facing: bool,
}

struct ShaderExecutor<'a> {
    module: &'a NagaModule,
    functions: &'a naga::Arena<NagaFunction>,
    function: &'a NagaFunction,
    globals: &'a mut HashMap<NagaHandle<NagaGlobalVariable>, ShaderValue>,
    textures: &'a HashMap<u32, TextureObject>,
    texture_units: &'a [TextureUnitState],
    arguments: Vec<ShaderValue>,
    locals: HashMap<NagaHandle<NagaLocalVariable>, ShaderValue>,
    call_results: HashMap<NagaHandle<NagaExpression>, ShaderValue>,
    typifier: NagaTypifier,
}

struct CompiledShaderSource {
    declarations: ShaderDeclarations,
    module: Option<NagaModule>,
    normalized_source: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebGlReadPixelsResult {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

#[derive(Clone, Copy)]
struct PixelRect {
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
}

impl WebGlStore {
    pub fn create_context(
        &mut self,
        node_id: u32,
        width: u32,
        height: u32,
        webgl2: bool,
        canvas_store: &mut CanvasStore,
    ) -> u32 {
        let ctx_id = node_id.max(1);
        let state = self
            .contexts
            .entry(ctx_id)
            .or_insert_with(|| WebGlState::new(width, height, webgl2));
        state.webgl2 = webgl2;
        state.ensure_dimensions(width, height);
        state.present(node_id, canvas_store, false);
        ctx_id
    }

    pub fn create_buffer(&mut self, ctx_id: u32, buffer_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.buffers.entry(buffer_id).or_default();
        }
    }

    pub fn delete_buffer(&mut self, ctx_id: u32, buffer_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.buffers.remove(&buffer_id);
            if state.bound_array_buffer == buffer_id {
                state.bound_array_buffer = 0;
            }
            if state.default_vertex_array.element_array_buffer == buffer_id {
                state.default_vertex_array.element_array_buffer = 0;
            }
            for vao in state.vertex_arrays.values_mut() {
                if vao.element_array_buffer == buffer_id {
                    vao.element_array_buffer = 0;
                }
                for attrib in vao.attributes.values_mut() {
                    if attrib.buffer_id == buffer_id {
                        attrib.buffer_id = 0;
                        attrib.enabled = false;
                    }
                }
            }
        }
    }

    pub fn create_shader(&mut self, ctx_id: u32, shader_id: u32, shader_type: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.shaders.insert(
                shader_id,
                ShaderObject {
                    shader_type,
                    source: String::new(),
                    compiled: false,
                    info_log: String::new(),
                    declarations: ShaderDeclarations {
                        stage: if shader_type == FRAGMENT_SHADER {
                            ShaderStageTag::Fragment
                        } else {
                            ShaderStageTag::Vertex
                        },
                        ..ShaderDeclarations::default()
                    },
                    module: None,
                    normalized_source: None,
                },
            );
        }
    }

    pub fn delete_shader(&mut self, ctx_id: u32, shader_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.shaders.remove(&shader_id);
            for program in state.programs.values_mut() {
                program.attached_shaders.retain(|id| *id != shader_id);
                if program.vertex_shader == shader_id {
                    program.vertex_shader = 0;
                }
                if program.fragment_shader == shader_id {
                    program.fragment_shader = 0;
                }
            }
        }
    }

    pub fn shader_source(&mut self, ctx_id: u32, shader_id: u32, source: String) {
        if let Some(shader) = self
            .contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.shaders.get_mut(&shader_id))
        {
            shader.source = source;
        }
    }

    pub fn compile_shader(&mut self, ctx_id: u32, shader_id: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        let Some(shader) = state.shaders.get_mut(&shader_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        match compile_shader_source(shader.shader_type, shader.source.as_str()) {
            Ok(compiled) => {
                shader.compiled = true;
                shader.info_log.clear();
                shader.declarations = compiled.declarations;
                shader.module = compiled.module;
                shader.normalized_source = compiled.normalized_source;
            }
            Err(info_log) => {
                shader.compiled = false;
                shader.info_log = info_log;
                shader.declarations = ShaderDeclarations {
                    stage: if shader.shader_type == FRAGMENT_SHADER {
                        ShaderStageTag::Fragment
                    } else {
                        ShaderStageTag::Vertex
                    },
                    ..ShaderDeclarations::default()
                };
                shader.module = None;
                shader.normalized_source = None;
            }
        }
    }

    pub fn get_shader_parameter(&mut self, ctx_id: u32, shader_id: u32, pname: u32) -> i32 {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return 0;
        };
        let Some(shader) = state.shaders.get(&shader_id) else {
            return 0;
        };
        match pname {
            COMPILE_STATUS => shader.compiled as i32,
            DELETE_STATUS => 0,
            SHADER_TYPE => shader.shader_type as i32,
            _ => 0,
        }
    }

    pub fn get_shader_info_log(&mut self, ctx_id: u32, shader_id: u32) -> String {
        self.contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.shaders.get(&shader_id))
            .map(|shader| shader.info_log.clone())
            .unwrap_or_default()
    }

    pub fn create_program(&mut self, ctx_id: u32, program_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.programs.insert(program_id, ProgramObject::default());
        }
    }

    pub fn delete_program(&mut self, ctx_id: u32, program_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.programs.remove(&program_id);
            if state.current_program == program_id {
                state.current_program = 0;
            }
        }
    }

    pub fn attach_shader(&mut self, ctx_id: u32, program_id: u32, shader_id: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        let Some(shader) = state.shaders.get(&shader_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        let Some(program) = state.programs.get_mut(&program_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        if !program.attached_shaders.contains(&shader_id) {
            program.attached_shaders.push(shader_id);
        }
        if shader.shader_type == VERTEX_SHADER {
            program.vertex_shader = shader_id;
        } else if shader.shader_type == FRAGMENT_SHADER {
            program.fragment_shader = shader_id;
        }
    }

    pub fn detach_shader(&mut self, ctx_id: u32, program_id: u32, shader_id: u32) {
        if let Some(program) = self
            .contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.programs.get_mut(&program_id))
        {
            program.attached_shaders.retain(|id| *id != shader_id);
            if program.vertex_shader == shader_id {
                program.vertex_shader = 0;
            }
            if program.fragment_shader == shader_id {
                program.fragment_shader = 0;
            }
        }
    }

    pub fn link_program(&mut self, ctx_id: u32, program_id: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        let Some(program) = state.programs.get_mut(&program_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        let Some(vertex_shader) = state.shaders.get(&program.vertex_shader).cloned() else {
            program.linked = false;
            program.info_log = "Missing vertex shader".to_string();
            return;
        };
        let Some(fragment_shader) = state.shaders.get(&program.fragment_shader).cloned() else {
            program.linked = false;
            program.info_log = "Missing fragment shader".to_string();
            return;
        };
        if !vertex_shader.compiled || !fragment_shader.compiled {
            program.linked = false;
            program.info_log = "Attached shader failed to compile".to_string();
            return;
        }

        let mut attributes = Vec::new();
        let mut attribute_locations = HashMap::new();
        for (index, attribute) in vertex_shader.declarations.attributes.iter().enumerate() {
            attribute_locations.insert(attribute.name.clone(), index as i32);
            attributes.push(AttributeInfo {
                name: attribute.name.clone(),
                ty: attribute.ty.clone(),
                location: index as i32,
            });
        }

        let mut uniforms = Vec::new();
        let mut uniform_lookup = HashMap::new();
        for uniform in vertex_shader
            .declarations
            .uniforms
            .iter()
            .chain(fragment_shader.declarations.uniforms.iter())
        {
            if uniform_lookup.contains_key(uniform.name.as_str()) {
                continue;
            }
            let info = UniformInfo {
                name: uniform.name.clone(),
                ty: uniform.ty.clone(),
            };
            uniform_lookup.insert(uniform.name.clone(), info.clone());
            uniforms.push(info);
        }

        program.linked = true;
        program.info_log.clear();
        program.attributes = attributes;
        program.attribute_locations = attribute_locations;
        program.uniforms = uniforms;
        program.uniform_lookup = uniform_lookup;
        program.semantics = infer_program_semantics(
            &vertex_shader.declarations,
            &fragment_shader.declarations,
            fragment_shader.source.as_str(),
        );
        program.executable = match (vertex_shader.module.clone(), fragment_shader.module.clone()) {
            (Some(vertex_module), Some(fragment_module)) => Some(ProgramExecutable {
                vertex: ShaderExecutable {
                    entry_point_index: find_main_entry_point(
                        &vertex_module,
                        NagaShaderStage::Vertex,
                    ),
                    module: vertex_module,
                },
                fragment: ShaderExecutable {
                    entry_point_index: find_main_entry_point(
                        &fragment_module,
                        NagaShaderStage::Fragment,
                    ),
                    module: fragment_module,
                },
            }),
            _ => None,
        };
    }

    pub fn get_program_parameter(&mut self, ctx_id: u32, program_id: u32, pname: u32) -> i32 {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return 0;
        };
        let Some(program) = state.programs.get(&program_id) else {
            return 0;
        };
        match pname {
            LINK_STATUS => program.linked as i32,
            DELETE_STATUS => 0,
            _ => 0,
        }
    }

    pub fn get_program_info_log(&mut self, ctx_id: u32, program_id: u32) -> String {
        self.contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.programs.get(&program_id))
            .map(|program| program.info_log.clone())
            .unwrap_or_default()
    }

    pub fn use_program(&mut self, ctx_id: u32, program_id: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if program_id != 0 && !state.programs.contains_key(&program_id) {
            state.push_error(INVALID_OPERATION);
            return;
        }
        state.current_program = program_id;
    }

    pub fn get_attrib_location(&mut self, ctx_id: u32, program_id: u32, name: &str) -> i32 {
        self.contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.programs.get(&program_id))
            .and_then(|program| program.attribute_locations.get(name))
            .copied()
            .unwrap_or(-1)
    }

    pub fn set_uniform_float(
        &mut self,
        ctx_id: u32,
        program_id: u32,
        name: &str,
        values: Vec<f32>,
    ) {
        if let Some(program) = self
            .contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.programs.get_mut(&program_id))
        {
            program
                .uniform_values
                .insert(name.to_string(), UniformValue::Float(values));
        }
    }

    pub fn set_uniform_int(&mut self, ctx_id: u32, program_id: u32, name: &str, values: Vec<i32>) {
        if let Some(program) = self
            .contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.programs.get_mut(&program_id))
        {
            program
                .uniform_values
                .insert(name.to_string(), UniformValue::Int(values));
        }
    }

    pub fn create_texture(&mut self, ctx_id: u32, texture_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.textures.insert(texture_id, TextureObject::new());
        }
    }

    pub fn delete_texture(&mut self, ctx_id: u32, texture_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.textures.remove(&texture_id);
            for unit in state.texture_units.iter_mut() {
                if unit.bound_2d == texture_id {
                    unit.bound_2d = 0;
                }
            }
            for framebuffer in state.framebuffers_obj.values_mut() {
                if framebuffer.color_texture == Some(texture_id) {
                    framebuffer.color_texture = None;
                }
            }
        }
    }

    pub fn active_texture(&mut self, ctx_id: u32, unit: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.active_texture_unit = unit.saturating_sub(TEXTURE0);
        }
    }

    pub fn bind_texture(&mut self, ctx_id: u32, target: u32, texture_id: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if target != TEXTURE_2D {
            state.push_error(INVALID_ENUM);
            return;
        }
        let slot = state.active_texture_unit as usize;
        if state.texture_units.len() <= slot {
            state
                .texture_units
                .resize_with(slot + 1, TextureUnitState::default);
        }
        state.texture_units[slot].bound_2d = texture_id;
    }

    pub fn tex_parameteri(&mut self, ctx_id: u32, target: u32, pname: u32, value: i32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if target != TEXTURE_2D {
            state.push_error(INVALID_ENUM);
            return;
        }
        let texture_id = state
            .texture_units
            .get(state.active_texture_unit as usize)
            .map(|unit| unit.bound_2d)
            .unwrap_or(0);
        let Some(texture) = state.textures.get_mut(&texture_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        match pname {
            TEXTURE_MIN_FILTER => texture.min_filter = value as u32,
            TEXTURE_MAG_FILTER => texture.mag_filter = value as u32,
            TEXTURE_WRAP_S => texture.wrap_s = value as u32,
            TEXTURE_WRAP_T => texture.wrap_t = value as u32,
            _ => state.push_error(INVALID_ENUM),
        }
    }

    pub fn pixel_storei(&mut self, ctx_id: u32, pname: u32, value: i32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        match pname {
            0x9240 => state.unpack_flip_y = value != 0,
            0x9241 => state.unpack_premultiply_alpha = value != 0,
            0x0CF5 => state.unpack_alignment = value.max(1),
            0x0D05 => state.pack_alignment = value.max(1),
            _ => state.push_error(INVALID_ENUM),
        }
    }

    pub fn tex_image_2d(
        &mut self,
        ctx_id: u32,
        target: u32,
        internal_format: u32,
        width: u32,
        height: u32,
        data: Vec<u8>,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if target != TEXTURE_2D {
            state.push_error(INVALID_ENUM);
            return;
        }
        let texture_id = state
            .texture_units
            .get(state.active_texture_unit as usize)
            .map(|unit| unit.bound_2d)
            .unwrap_or(0);
        let Some(texture) = state.textures.get_mut(&texture_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        texture.width = width.max(1);
        texture.height = height.max(1);
        texture.internal_format = internal_format;
        texture.data = normalize_rgba_pixels(width.max(1), height.max(1), data);
        texture.mipmaps.clear();
    }

    pub fn tex_sub_image_2d(
        &mut self,
        ctx_id: u32,
        target: u32,
        xoffset: u32,
        yoffset: u32,
        width: u32,
        height: u32,
        data: Vec<u8>,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if target != TEXTURE_2D {
            state.push_error(INVALID_ENUM);
            return;
        }
        let texture_id = state
            .texture_units
            .get(state.active_texture_unit as usize)
            .map(|unit| unit.bound_2d)
            .unwrap_or(0);
        let Some(texture) = state.textures.get_mut(&texture_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        let source = normalize_rgba_pixels(width.max(1), height.max(1), data);
        for row in 0..height as usize {
            for col in 0..width as usize {
                let dx = xoffset as usize + col;
                let dy = yoffset as usize + row;
                if dx >= texture.width as usize || dy >= texture.height as usize {
                    continue;
                }
                let src = (row * width as usize + col) * 4;
                let dst = (dy * texture.width as usize + dx) * 4;
                texture.data[dst..dst + 4].copy_from_slice(&source[src..src + 4]);
            }
        }
    }

    pub fn generate_mipmap(&mut self, ctx_id: u32, target: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if target != TEXTURE_2D {
            state.push_error(INVALID_ENUM);
            return;
        }
        let texture_id = state
            .texture_units
            .get(state.active_texture_unit as usize)
            .map(|unit| unit.bound_2d)
            .unwrap_or(0);
        let Some(texture) = state.textures.get_mut(&texture_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        texture.mipmaps =
            generate_mip_chain(texture.width, texture.height, texture.data.as_slice());
    }

    pub fn create_vertex_array(&mut self, ctx_id: u32, vao_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state
                .vertex_arrays
                .insert(vao_id, VertexArrayObject::default());
        }
    }

    pub fn delete_vertex_array(&mut self, ctx_id: u32, vao_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.vertex_arrays.remove(&vao_id);
            if state.bound_vertex_array == vao_id {
                state.bound_vertex_array = 0;
            }
        }
    }

    pub fn bind_vertex_array(&mut self, ctx_id: u32, vao_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.bound_vertex_array = vao_id;
        }
    }

    pub fn bind_buffer(&mut self, ctx_id: u32, target: u32, buffer_id: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if target == ARRAY_BUFFER {
            state.bound_array_buffer = buffer_id;
        } else if target == ELEMENT_ARRAY_BUFFER {
            if state.bound_vertex_array == 0 {
                state.default_vertex_array.element_array_buffer = buffer_id;
            } else {
                state
                    .vertex_arrays
                    .entry(state.bound_vertex_array)
                    .or_default()
                    .element_array_buffer = buffer_id;
            }
        } else {
            state.push_error(INVALID_ENUM);
            return;
        }
        if let Some(buffer) = state.buffers.get_mut(&buffer_id) {
            buffer.target = target;
        }
    }

    pub fn buffer_data(
        &mut self,
        ctx_id: u32,
        target: u32,
        usage: u32,
        data: Option<Vec<u8>>,
        size: Option<u32>,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        let buffer_id = if target == ARRAY_BUFFER {
            state.bound_array_buffer
        } else if target == ELEMENT_ARRAY_BUFFER {
            if state.bound_vertex_array == 0 {
                state.default_vertex_array.element_array_buffer
            } else {
                state
                    .vertex_arrays
                    .get(&state.bound_vertex_array)
                    .map(|vao| vao.element_array_buffer)
                    .unwrap_or(0)
            }
        } else {
            state.push_error(INVALID_ENUM);
            return;
        };
        let Some(buffer) = state.buffers.get_mut(&buffer_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        buffer.target = target;
        buffer.usage = usage;
        buffer.data = if let Some(data) = data {
            data
        } else {
            vec![0; size.unwrap_or(0) as usize]
        };
    }

    pub fn buffer_sub_data(&mut self, ctx_id: u32, target: u32, offset: u32, data: Vec<u8>) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        let buffer_id = if target == ARRAY_BUFFER {
            state.bound_array_buffer
        } else if target == ELEMENT_ARRAY_BUFFER {
            if state.bound_vertex_array == 0 {
                state.default_vertex_array.element_array_buffer
            } else {
                state
                    .vertex_arrays
                    .get(&state.bound_vertex_array)
                    .map(|vao| vao.element_array_buffer)
                    .unwrap_or(0)
            }
        } else {
            state.push_error(INVALID_ENUM);
            return;
        };
        let Some(buffer) = state.buffers.get_mut(&buffer_id) else {
            state.push_error(INVALID_OPERATION);
            return;
        };
        let required = offset as usize + data.len();
        if buffer.data.len() < required {
            buffer.data.resize(required, 0);
        }
        buffer.data[offset as usize..required].copy_from_slice(&data);
    }

    pub fn vertex_attrib_pointer(
        &mut self,
        ctx_id: u32,
        index: u32,
        size: i32,
        data_type: u32,
        normalized: bool,
        stride: i32,
        offset: i32,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        let bound_array_buffer = state.bound_array_buffer;
        let attrib = state
            .current_vertex_array_mut()
            .attributes
            .entry(index)
            .or_insert_with(default_attrib_state);
        attrib.buffer_id = bound_array_buffer;
        attrib.size = size.clamp(1, 4);
        attrib.data_type = data_type;
        attrib.normalized = normalized;
        attrib.stride = stride.max(0);
        attrib.offset = offset.max(0);
    }

    pub fn set_vertex_attrib_enabled(&mut self, ctx_id: u32, index: u32, enabled: bool) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            let attrib = state
                .current_vertex_array_mut()
                .attributes
                .entry(index)
                .or_insert_with(default_attrib_state);
            attrib.enabled = enabled;
        }
    }

    pub fn set_vertex_attrib_value(&mut self, ctx_id: u32, index: u32, value: [f32; 4]) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            let attrib = state
                .current_vertex_array_mut()
                .attributes
                .entry(index)
                .or_insert_with(default_attrib_state);
            attrib.current_value = value;
        }
    }

    pub fn clear_color(&mut self, ctx_id: u32, r: f32, g: f32, b: f32, a: f32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.clear_color = [r, g, b, a];
        }
    }

    pub fn clear_depth(&mut self, ctx_id: u32, value: f32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.clear_depth = value;
        }
    }

    pub fn clear_stencil(&mut self, ctx_id: u32, value: i32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.clear_stencil = value;
        }
    }

    pub fn stencil_func(&mut self, ctx_id: u32, func: u32, reference: i32, mask: u32) {
        self.stencil_func_separate(ctx_id, FRONT_AND_BACK, func, reference, mask);
    }

    pub fn stencil_func_separate(
        &mut self,
        ctx_id: u32,
        face: u32,
        func: u32,
        reference: i32,
        mask: u32,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if !matches!(
            func,
            NEVER | LESS | LEQUAL | GREATER | GEQUAL | EQUAL | NOTEQUAL | ALWAYS
        ) {
            state.push_error(INVALID_ENUM);
            return;
        }
        if !apply_stencil_faces(face, state, |stencil| {
            stencil.func = func;
            stencil.reference = reference;
            stencil.value_mask = mask & 0xFF;
        }) {
            state.push_error(INVALID_ENUM);
        }
    }

    pub fn stencil_mask(&mut self, ctx_id: u32, mask: u32) {
        self.stencil_mask_separate(ctx_id, FRONT_AND_BACK, mask);
    }

    pub fn stencil_mask_separate(&mut self, ctx_id: u32, face: u32, mask: u32) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if !apply_stencil_faces(face, state, |stencil| {
            stencil.write_mask = mask & 0xFF;
        }) {
            state.push_error(INVALID_ENUM);
        }
    }

    pub fn stencil_op(&mut self, ctx_id: u32, fail: u32, depth_fail: u32, pass: u32) {
        self.stencil_op_separate(ctx_id, FRONT_AND_BACK, fail, depth_fail, pass);
    }

    pub fn stencil_op_separate(
        &mut self,
        ctx_id: u32,
        face: u32,
        fail: u32,
        depth_fail: u32,
        pass: u32,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if !is_valid_stencil_op(fail)
            || !is_valid_stencil_op(depth_fail)
            || !is_valid_stencil_op(pass)
        {
            state.push_error(INVALID_ENUM);
            return;
        }
        if !apply_stencil_faces(face, state, |stencil| {
            stencil.fail_op = fail;
            stencil.depth_fail_op = depth_fail;
            stencil.pass_op = pass;
        }) {
            state.push_error(INVALID_ENUM);
        }
    }

    pub fn viewport(&mut self, ctx_id: u32, x: i32, y: i32, width: i32, height: i32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.viewport = [x, y, width.max(1), height.max(1)];
        }
    }

    pub fn scissor(&mut self, ctx_id: u32, x: i32, y: i32, width: i32, height: i32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.scissor = [x, y, width.max(1), height.max(1)];
        }
    }

    pub fn color_mask(&mut self, ctx_id: u32, red: bool, green: bool, blue: bool, alpha: bool) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.color_mask = [red, green, blue, alpha];
        }
    }

    pub fn depth_mask(&mut self, ctx_id: u32, enabled: bool) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.depth_mask = enabled;
        }
    }

    pub fn depth_func(&mut self, ctx_id: u32, value: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.depth_func = value;
        }
    }

    pub fn cull_face_mode(&mut self, ctx_id: u32, value: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.cull_face_mode = value;
        }
    }

    pub fn front_face(&mut self, ctx_id: u32, value: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.front_face = value;
        }
    }

    pub fn line_width(&mut self, ctx_id: u32, value: f32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.line_width = if value.is_finite() {
                value.max(0.0)
            } else {
                1.0
            };
        }
    }

    pub fn polygon_offset(&mut self, ctx_id: u32, factor: f32, units: f32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.polygon_offset_factor = factor;
            state.polygon_offset_units = units;
        }
    }

    pub fn blend_func(&mut self, ctx_id: u32, src: u32, dst: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.blend_src_rgb = src;
            state.blend_dst_rgb = dst;
            state.blend_src_alpha = src;
            state.blend_dst_alpha = dst;
        }
    }

    pub fn blend_func_separate(
        &mut self,
        ctx_id: u32,
        src_rgb: u32,
        dst_rgb: u32,
        src_alpha: u32,
        dst_alpha: u32,
    ) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.blend_src_rgb = src_rgb;
            state.blend_dst_rgb = dst_rgb;
            state.blend_src_alpha = src_alpha;
            state.blend_dst_alpha = dst_alpha;
        }
    }

    pub fn blend_equation(&mut self, ctx_id: u32, mode: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.blend_equation_rgb = mode;
            state.blend_equation_alpha = mode;
        }
    }

    pub fn blend_equation_separate(&mut self, ctx_id: u32, rgb: u32, alpha: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.blend_equation_rgb = rgb;
            state.blend_equation_alpha = alpha;
        }
    }

    pub fn create_framebuffer(&mut self, ctx_id: u32, framebuffer_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state
                .framebuffers_obj
                .insert(framebuffer_id, FramebufferObject::default());
        }
    }

    pub fn bind_framebuffer(&mut self, ctx_id: u32, _target: u32, framebuffer_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.bound_framebuffer = framebuffer_id;
        }
    }

    pub fn framebuffer_texture_2d(
        &mut self,
        ctx_id: u32,
        _target: u32,
        attachment: u32,
        _textarget: u32,
        texture_id: u32,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        if attachment != COLOR_ATTACHMENT0 {
            return;
        }
        if let Some(framebuffer) = state.framebuffers_obj.get_mut(&state.bound_framebuffer) {
            framebuffer.color_texture = Some(texture_id);
        }
    }

    pub fn check_framebuffer_status(&mut self, ctx_id: u32, _target: u32) -> u32 {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return FRAMEBUFFER_COMPLETE;
        };
        if state.bound_framebuffer == 0 {
            return FRAMEBUFFER_COMPLETE;
        }
        if let Some(framebuffer) = state.framebuffers_obj.get(&state.bound_framebuffer) {
            if let Some(texture_id) = framebuffer.color_texture {
                if state.textures.contains_key(&texture_id) {
                    return FRAMEBUFFER_COMPLETE;
                }
            }
        }
        FRAMEBUFFER_COMPLETE
    }

    pub fn create_renderbuffer(&mut self, ctx_id: u32, renderbuffer_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state
                .renderbuffers
                .insert(renderbuffer_id, RenderbufferObject::default());
        }
    }

    pub fn bind_renderbuffer(&mut self, ctx_id: u32, _target: u32, renderbuffer_id: u32) {
        if let Some(state) = self.contexts.get_mut(&ctx_id) {
            state.bound_renderbuffer = renderbuffer_id;
        }
    }

    pub fn renderbuffer_storage(
        &mut self,
        ctx_id: u32,
        _target: u32,
        internal_format: u32,
        width: u32,
        height: u32,
    ) {
        if let Some(renderbuffer) = self
            .contexts
            .get_mut(&ctx_id)
            .and_then(|state| state.renderbuffers.get_mut(&state.bound_renderbuffer))
        {
            renderbuffer.internal_format = internal_format;
            renderbuffer.width = width;
            renderbuffer.height = height;
        }
    }

    pub fn set_capability(&mut self, ctx_id: u32, capability: u32, enabled: bool) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        match capability {
            BLEND => state.blend = enabled,
            CULL_FACE => state.cull_face = enabled,
            DITHER => {}
            STENCIL_TEST => state.stencil_test = enabled,
            DEPTH_TEST => state.depth_test = enabled,
            SCISSOR_TEST => state.scissor_test = enabled,
            POLYGON_OFFSET_FILL => state.polygon_offset_fill = enabled,
            SAMPLE_ALPHA_TO_COVERAGE | SAMPLE_COVERAGE => {}
            _ => state.push_error(INVALID_ENUM),
        }
    }

    pub fn clear(
        &mut self,
        ctx_id: u32,
        node_id: u32,
        width: u32,
        height: u32,
        mask: u32,
        canvas_store: &mut CanvasStore,
        overlay_debug_label: bool,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        state.ensure_dimensions(width, height);
        state.clear(mask);
        if state.bound_framebuffer == 0 {
            state.present(node_id, canvas_store, overlay_debug_label);
        }
    }

    pub fn draw_arrays(
        &mut self,
        ctx_id: u32,
        node_id: u32,
        width: u32,
        height: u32,
        mode: u32,
        first: i32,
        count: i32,
        canvas_store: &mut CanvasStore,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        state.ensure_dimensions(width, height);
        let drawing_to_default = state.bound_framebuffer == 0;
        if !state.draw(mode, first, count, None) {
            if drawing_to_default {
                state.clear(COLOR_BUFFER_BIT);
                state.present(node_id, canvas_store, true);
            }
            return;
        }
        if drawing_to_default {
            state.present(node_id, canvas_store, false);
        }
    }

    pub fn draw_arrays_compat(
        &mut self,
        ctx_id: u32,
        node_id: u32,
        width: u32,
        height: u32,
        canvas_store: &mut CanvasStore,
    ) {
        self.draw_arrays(
            ctx_id,
            node_id,
            width,
            height,
            TRIANGLES,
            0,
            3,
            canvas_store,
        );
    }

    pub fn draw_elements(
        &mut self,
        ctx_id: u32,
        node_id: u32,
        width: u32,
        height: u32,
        mode: u32,
        count: i32,
        index_type: u32,
        offset: i32,
        canvas_store: &mut CanvasStore,
    ) {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return;
        };
        state.ensure_dimensions(width, height);
        let drawing_to_default = state.bound_framebuffer == 0;
        if !state.draw(mode, 0, count, Some((index_type, offset))) {
            if drawing_to_default {
                state.clear(COLOR_BUFFER_BIT);
                state.present(node_id, canvas_store, true);
            }
            return;
        }
        if drawing_to_default {
            state.present(node_id, canvas_store, false);
        }
    }

    pub fn read_pixels(
        &mut self,
        ctx_id: u32,
        width: u32,
        height: u32,
        x: i32,
        y: i32,
        read_width: u32,
        read_height: u32,
    ) -> WebGlReadPixelsResult {
        let Some(state) = self.contexts.get_mut(&ctx_id) else {
            return WebGlReadPixelsResult {
                width: read_width,
                height: read_height,
                data: vec![0; (read_width as usize) * (read_height as usize) * 4],
            };
        };
        state.ensure_dimensions(width, height);
        state.read_pixels(x, y, read_width, read_height)
    }

    pub fn get_error(&mut self, ctx_id: u32) -> u32 {
        self.contexts
            .get_mut(&ctx_id)
            .map(WebGlState::pop_error)
            .unwrap_or(NO_ERROR)
    }
}

impl WebGlState {
    fn new(width: u32, height: u32, webgl2: bool) -> Self {
        let width = width.max(1);
        let height = height.max(1);
        let pixel_count = (width as usize) * (height as usize);
        Self {
            framebuffer: vec![0; pixel_count * 4],
            depth_buffer: vec![1.0; pixel_count],
            stencil_buffer: vec![0; pixel_count],
            width,
            height,
            webgl2,
            clear_color: [0.0, 0.0, 0.0, 0.0],
            clear_depth: 1.0,
            clear_stencil: 0,
            viewport: [0, 0, width as i32, height as i32],
            scissor: [0, 0, width as i32, height as i32],
            depth_test: false,
            depth_func: LESS,
            depth_mask: true,
            blend: false,
            blend_src_rgb: 1,
            blend_dst_rgb: 0,
            blend_src_alpha: 1,
            blend_dst_alpha: 0,
            blend_equation_rgb: 0x8006,
            blend_equation_alpha: 0x8006,
            cull_face: false,
            cull_face_mode: BACK,
            front_face: CCW,
            stencil_test: false,
            stencil_front: StencilFaceState::default(),
            stencil_back: StencilFaceState::default(),
            scissor_test: false,
            color_mask: [true, true, true, true],
            polygon_offset_fill: false,
            polygon_offset_factor: 0.0,
            polygon_offset_units: 0.0,
            line_width: 1.0,
            unpack_flip_y: false,
            unpack_premultiply_alpha: false,
            pack_alignment: 4,
            unpack_alignment: 4,
            buffers: HashMap::new(),
            textures: HashMap::new(),
            shaders: HashMap::new(),
            programs: HashMap::new(),
            framebuffers_obj: HashMap::new(),
            renderbuffers: HashMap::new(),
            vertex_arrays: HashMap::new(),
            default_vertex_array: VertexArrayObject::default(),
            current_program: 0,
            bound_array_buffer: 0,
            active_texture_unit: 0,
            texture_units: vec![TextureUnitState::default(); 32],
            bound_vertex_array: 0,
            bound_framebuffer: 0,
            bound_renderbuffer: 0,
            errors: VecDeque::new(),
        }
    }

    fn ensure_dimensions(&mut self, width: u32, height: u32) {
        let width = width.max(1);
        let height = height.max(1);
        if self.width == width && self.height == height {
            return;
        }
        self.width = width;
        self.height = height;
        let pixel_count = (width as usize) * (height as usize);
        self.framebuffer.resize(pixel_count * 4, 0);
        self.framebuffer.fill(0);
        self.depth_buffer.resize(pixel_count, self.clear_depth);
        self.depth_buffer.fill(self.clear_depth);
        self.stencil_buffer
            .resize(pixel_count, self.clear_stencil as u8);
        self.stencil_buffer.fill(self.clear_stencil as u8);
        self.viewport = [0, 0, width as i32, height as i32];
        self.scissor = [0, 0, width as i32, height as i32];
    }

    fn current_vertex_array(&self) -> &VertexArrayObject {
        if self.bound_vertex_array == 0 {
            &self.default_vertex_array
        } else {
            self.vertex_arrays
                .get(&self.bound_vertex_array)
                .unwrap_or(&self.default_vertex_array)
        }
    }

    fn current_vertex_array_mut(&mut self) -> &mut VertexArrayObject {
        if self.bound_vertex_array == 0 {
            &mut self.default_vertex_array
        } else {
            self.vertex_arrays
                .entry(self.bound_vertex_array)
                .or_default()
        }
    }

    fn clear(&mut self, mask: u32) {
        if self.bound_framebuffer == 0 {
            clear_buffers(
                self.width,
                self.height,
                self.active_clear_rect_for(self.width, self.height),
                mask,
                self.clear_color,
                self.clear_depth,
                self.clear_stencil,
                self.depth_mask,
                self.stencil_front.write_mask,
                self.color_mask,
                self.framebuffer.as_mut_slice(),
                self.depth_buffer.as_mut_slice(),
                self.stencil_buffer.as_mut_slice(),
            );
            return;
        }

        let Some(texture_id) = self
            .framebuffers_obj
            .get(&self.bound_framebuffer)
            .and_then(|framebuffer| framebuffer.color_texture)
        else {
            return;
        };
        let Some((target_width, target_height)) = self
            .textures
            .get(&texture_id)
            .map(|texture| (texture.width.max(1), texture.height.max(1)))
        else {
            return;
        };
        let rect = self.active_clear_rect_for(target_width, target_height);
        if let Some(texture) = self.textures.get_mut(&texture_id) {
            let framebuffer = self
                .framebuffers_obj
                .entry(self.bound_framebuffer)
                .or_default();
            ensure_framebuffer_buffers(
                framebuffer,
                target_width,
                target_height,
                self.clear_depth,
                self.clear_stencil,
            );
            clear_buffers(
                target_width,
                target_height,
                rect,
                mask,
                self.clear_color,
                self.clear_depth,
                self.clear_stencil,
                self.depth_mask,
                self.stencil_front.write_mask,
                self.color_mask,
                texture.data.as_mut_slice(),
                framebuffer.depth_buffer.as_mut_slice(),
                framebuffer.stencil_buffer.as_mut_slice(),
            );
        }
    }

    fn draw(
        &mut self,
        mode: u32,
        first: i32,
        count: i32,
        element_info: Option<(u32, i32)>,
    ) -> bool {
        if count <= 0 {
            return true;
        }
        if self.current_program == 0 {
            self.push_error(INVALID_OPERATION);
            return false;
        }
        let Some(program) = self.programs.get(&self.current_program).cloned() else {
            self.push_error(INVALID_OPERATION);
            return false;
        };
        if !program.linked {
            self.push_error(INVALID_OPERATION);
            return false;
        }

        let buffers = self.buffers.clone();
        let textures = self.textures.clone();
        let vao = self.current_vertex_array().clone();
        let indices = if let Some((index_type, offset)) = element_info {
            match fetch_indices(&vao, &buffers, index_type, offset, count) {
                Some(indices) => indices,
                None => {
                    self.push_error(INVALID_OPERATION);
                    return false;
                }
            }
        } else {
            (0..count).map(|value| first + value).collect::<Vec<_>>()
        };

        let mut vertices = Vec::with_capacity(indices.len());
        for vertex_index in indices {
            if vertex_index < 0 {
                continue;
            }
            vertices.push(build_vertex_outputs(
                vertex_index as usize,
                &program,
                &vao,
                &buffers,
            ));
        }

        let (target_width, target_height) = if self.bound_framebuffer == 0 {
            (self.width, self.height)
        } else {
            match self
                .framebuffers_obj
                .get(&self.bound_framebuffer)
                .and_then(|framebuffer| framebuffer.color_texture)
                .and_then(|texture_id| self.textures.get(&texture_id))
                .map(|texture| (texture.width.max(1), texture.height.max(1)))
            {
                Some(dimensions) => dimensions,
                None => {
                    self.push_error(INVALID_OPERATION);
                    return false;
                }
            }
        };
        let viewport = self.viewport;
        let scissor = self.active_scissor_rect_for(target_width, target_height);
        let depth_test = self.depth_test;
        let depth_func = self.depth_func;
        let depth_mask = self.depth_mask;
        let blend = self.blend;
        let blend_src_rgb = self.blend_src_rgb;
        let blend_dst_rgb = self.blend_dst_rgb;
        let blend_src_alpha = self.blend_src_alpha;
        let blend_dst_alpha = self.blend_dst_alpha;
        let blend_equation_rgb = self.blend_equation_rgb;
        let blend_equation_alpha = self.blend_equation_alpha;
        let color_mask = self.color_mask;
        let cull_face = self.cull_face;
        let cull_face_mode = self.cull_face_mode;
        let front_face = self.front_face;
        let stencil_test = self.stencil_test;
        let stencil_front = self.stencil_front;
        let stencil_back = self.stencil_back;

        let triangles = assemble_triangles(mode, &vertices);
        let lines = assemble_lines(mode, &vertices);
        let points = if mode == POINTS {
            vertices.clone()
        } else {
            Vec::new()
        };
        if triangles.is_empty() && lines.is_empty() && points.is_empty() {
            self.push_error(INVALID_ENUM);
            return false;
        }

        if self.bound_framebuffer == 0 {
            for triangle in triangles {
                rasterize_triangle(
                    triangle,
                    &program,
                    &textures,
                    &self.texture_units,
                    viewport,
                    scissor,
                    depth_test,
                    depth_func,
                    depth_mask,
                    blend,
                    blend_src_rgb,
                    blend_dst_rgb,
                    blend_src_alpha,
                    blend_dst_alpha,
                    blend_equation_rgb,
                    blend_equation_alpha,
                    color_mask,
                    cull_face,
                    cull_face_mode,
                    front_face,
                    stencil_test,
                    stencil_front,
                    stencil_back,
                    target_width,
                    target_height,
                    self.framebuffer.as_mut_slice(),
                    self.depth_buffer.as_mut_slice(),
                    self.stencil_buffer.as_mut_slice(),
                );
            }
            for line in lines {
                rasterize_line(
                    line,
                    &program,
                    &textures,
                    &self.texture_units,
                    viewport,
                    scissor,
                    depth_test,
                    depth_func,
                    depth_mask,
                    blend,
                    blend_src_rgb,
                    blend_dst_rgb,
                    blend_src_alpha,
                    blend_dst_alpha,
                    blend_equation_rgb,
                    blend_equation_alpha,
                    color_mask,
                    self.line_width,
                    stencil_test,
                    stencil_front,
                    stencil_back,
                    target_width,
                    target_height,
                    self.framebuffer.as_mut_slice(),
                    self.depth_buffer.as_mut_slice(),
                    self.stencil_buffer.as_mut_slice(),
                );
            }
            for point in points {
                rasterize_point(
                    point,
                    &program,
                    &textures,
                    &self.texture_units,
                    viewport,
                    scissor,
                    depth_test,
                    depth_func,
                    depth_mask,
                    blend,
                    blend_src_rgb,
                    blend_dst_rgb,
                    blend_src_alpha,
                    blend_dst_alpha,
                    blend_equation_rgb,
                    blend_equation_alpha,
                    color_mask,
                    stencil_test,
                    stencil_front,
                    stencil_back,
                    target_width,
                    target_height,
                    self.framebuffer.as_mut_slice(),
                    self.depth_buffer.as_mut_slice(),
                    self.stencil_buffer.as_mut_slice(),
                );
            }
            return true;
        }

        let Some(texture_id) = self
            .framebuffers_obj
            .get(&self.bound_framebuffer)
            .and_then(|framebuffer| framebuffer.color_texture)
        else {
            self.push_error(INVALID_OPERATION);
            return false;
        };
        let Some(texture) = self.textures.get_mut(&texture_id) else {
            self.push_error(INVALID_OPERATION);
            return false;
        };
        let framebuffer = self
            .framebuffers_obj
            .entry(self.bound_framebuffer)
            .or_default();
        ensure_framebuffer_buffers(
            framebuffer,
            target_width,
            target_height,
            self.clear_depth,
            self.clear_stencil,
        );
        for triangle in triangles {
            rasterize_triangle(
                triangle,
                &program,
                &textures,
                &self.texture_units,
                viewport,
                scissor,
                depth_test,
                depth_func,
                depth_mask,
                blend,
                blend_src_rgb,
                blend_dst_rgb,
                blend_src_alpha,
                blend_dst_alpha,
                blend_equation_rgb,
                blend_equation_alpha,
                color_mask,
                cull_face,
                cull_face_mode,
                front_face,
                stencil_test,
                stencil_front,
                stencil_back,
                target_width,
                target_height,
                texture.data.as_mut_slice(),
                framebuffer.depth_buffer.as_mut_slice(),
                framebuffer.stencil_buffer.as_mut_slice(),
            );
        }
        for line in lines {
            rasterize_line(
                line,
                &program,
                &textures,
                &self.texture_units,
                viewport,
                scissor,
                depth_test,
                depth_func,
                depth_mask,
                blend,
                blend_src_rgb,
                blend_dst_rgb,
                blend_src_alpha,
                blend_dst_alpha,
                blend_equation_rgb,
                blend_equation_alpha,
                color_mask,
                self.line_width,
                stencil_test,
                stencil_front,
                stencil_back,
                target_width,
                target_height,
                texture.data.as_mut_slice(),
                framebuffer.depth_buffer.as_mut_slice(),
                framebuffer.stencil_buffer.as_mut_slice(),
            );
        }
        for point in points {
            rasterize_point(
                point,
                &program,
                &textures,
                &self.texture_units,
                viewport,
                scissor,
                depth_test,
                depth_func,
                depth_mask,
                blend,
                blend_src_rgb,
                blend_dst_rgb,
                blend_src_alpha,
                blend_dst_alpha,
                blend_equation_rgb,
                blend_equation_alpha,
                color_mask,
                stencil_test,
                stencil_front,
                stencil_back,
                target_width,
                target_height,
                texture.data.as_mut_slice(),
                framebuffer.depth_buffer.as_mut_slice(),
                framebuffer.stencil_buffer.as_mut_slice(),
            );
        }

        true
    }

    fn active_clear_rect_for(&self, width: u32, height: u32) -> Option<PixelRect> {
        let (x, y, rect_width, rect_height) = if self.scissor_test {
            (
                self.scissor[0],
                self.scissor[1],
                self.scissor[2],
                self.scissor[3],
            )
        } else {
            (0, 0, width as i32, height as i32)
        };
        let x0 = x.clamp(0, width as i32);
        let x1 = (x + rect_width.max(0)).clamp(0, width as i32);
        let y0 = y.clamp(0, height as i32);
        let y1 = (y + rect_height.max(0)).clamp(0, height as i32);
        if x0 >= x1 || y0 >= y1 {
            return None;
        }
        Some(PixelRect {
            x0: x0 as usize,
            y0: (height as i32 - y1) as usize,
            x1: x1 as usize,
            y1: (height as i32 - y0) as usize,
        })
    }

    fn active_scissor_rect_for(&self, width: u32, height: u32) -> Option<PixelRect> {
        if !self.scissor_test {
            return Some(PixelRect {
                x0: 0,
                y0: 0,
                x1: width as usize,
                y1: height as usize,
            });
        }
        self.active_clear_rect_for(width, height)
    }

    fn read_pixels(
        &self,
        x: i32,
        y: i32,
        read_width: u32,
        read_height: u32,
    ) -> WebGlReadPixelsResult {
        if self.bound_framebuffer == 0 {
            return read_pixels_from_buffer(
                self.width,
                self.height,
                self.framebuffer.as_slice(),
                x,
                y,
                read_width,
                read_height,
            );
        }
        if let Some(framebuffer) = self.framebuffers_obj.get(&self.bound_framebuffer) {
            if let Some(texture_id) = framebuffer.color_texture {
                if let Some(texture) = self.textures.get(&texture_id) {
                    return read_pixels_from_buffer(
                        texture.width.max(1),
                        texture.height.max(1),
                        texture.data.as_slice(),
                        x,
                        y,
                        read_width,
                        read_height,
                    );
                }
            }
        }
        WebGlReadPixelsResult {
            width: read_width.max(1),
            height: read_height.max(1),
            data: vec![0; (read_width.max(1) * read_height.max(1) * 4) as usize],
        }
    }

    fn present(&self, node_id: u32, canvas_store: &mut CanvasStore, overlay_debug_label: bool) {
        canvas_store.write_rgba_pixels(node_id, self.width, self.height, &self.framebuffer);
        if overlay_debug_label && self.width >= 48 && self.height >= 24 {
            overlay_debug_text(canvas_store, node_id, self.width, self.height);
        }
    }

    fn pop_error(&mut self) -> u32 {
        self.errors.pop_front().unwrap_or(NO_ERROR)
    }

    fn push_error(&mut self, error: u32) {
        if self.errors.len() < 16 {
            self.errors.push_back(error);
        }
    }
}

fn apply_stencil_faces(
    face: u32,
    state: &mut WebGlState,
    mut update: impl FnMut(&mut StencilFaceState),
) -> bool {
    match face {
        FRONT => update(&mut state.stencil_front),
        BACK => update(&mut state.stencil_back),
        FRONT_AND_BACK => {
            update(&mut state.stencil_front);
            update(&mut state.stencil_back);
        }
        _ => return false,
    }
    true
}

fn is_valid_stencil_op(value: u32) -> bool {
    matches!(
        value,
        KEEP | ZERO | REPLACE | INCR | DECR | INVERT | INCR_WRAP | DECR_WRAP
    )
}

fn clear_buffers(
    width: u32,
    _height: u32,
    rect: Option<PixelRect>,
    mask: u32,
    clear_color: [f32; 4],
    clear_depth: f32,
    clear_stencil: i32,
    depth_mask: bool,
    stencil_write_mask: u32,
    color_mask: [bool; 4],
    framebuffer: &mut [u8],
    depth_buffer: &mut [f32],
    stencil_buffer: &mut [u8],
) {
    let Some(rect) = rect else {
        return;
    };

    if (mask & COLOR_BUFFER_BIT) != 0 {
        let clear = [
            float_to_u8(clear_color[0]),
            float_to_u8(clear_color[1]),
            float_to_u8(clear_color[2]),
            float_to_u8(clear_color[3]),
        ];
        for py in rect.y0..rect.y1 {
            for px in rect.x0..rect.x1 {
                let offset = ((py * width as usize) + px) * 4;
                if color_mask[0] {
                    framebuffer[offset] = clear[0];
                }
                if color_mask[1] {
                    framebuffer[offset + 1] = clear[1];
                }
                if color_mask[2] {
                    framebuffer[offset + 2] = clear[2];
                }
                if color_mask[3] {
                    framebuffer[offset + 3] = clear[3];
                }
            }
        }
    }

    if (mask & DEPTH_BUFFER_BIT) != 0 && depth_mask {
        for py in rect.y0..rect.y1 {
            for px in rect.x0..rect.x1 {
                let offset = py * width as usize + px;
                depth_buffer[offset] = clear_depth;
            }
        }
    }

    if (mask & STENCIL_BUFFER_BIT) != 0 {
        let clear = clear_stencil as u8;
        let write_mask = (stencil_write_mask & 0xFF) as u8;
        for py in rect.y0..rect.y1 {
            for px in rect.x0..rect.x1 {
                let offset = py * width as usize + px;
                stencil_buffer[offset] =
                    (stencil_buffer[offset] & !write_mask) | (clear & write_mask);
            }
        }
    }
}

fn ensure_framebuffer_buffers(
    framebuffer: &mut FramebufferObject,
    width: u32,
    height: u32,
    clear_depth: f32,
    clear_stencil: i32,
) {
    if framebuffer.width == width
        && framebuffer.height == height
        && framebuffer.depth_buffer.len() == (width * height) as usize
        && framebuffer.stencil_buffer.len() == (width * height) as usize
    {
        return;
    }
    framebuffer.width = width;
    framebuffer.height = height;
    framebuffer.depth_buffer = vec![clear_depth; (width * height) as usize];
    framebuffer.stencil_buffer = vec![clear_stencil as u8; (width * height) as usize];
}

fn read_pixels_from_buffer(
    width: u32,
    height: u32,
    framebuffer: &[u8],
    x: i32,
    y: i32,
    read_width: u32,
    read_height: u32,
) -> WebGlReadPixelsResult {
    let mut data = vec![0; (read_width as usize) * (read_height as usize) * 4];
    let read_width = read_width.max(1);
    let read_height = read_height.max(1);
    for row in 0..read_height as i32 {
        for col in 0..read_width as i32 {
            let dest_offset = ((row as usize) * read_width as usize + col as usize) * 4;
            let src_x = x + col;
            let src_y_from_bottom = y + row;
            if src_x < 0
                || src_y_from_bottom < 0
                || src_x >= width as i32
                || src_y_from_bottom >= height as i32
            {
                continue;
            }
            let src_y = height as i32 - 1 - src_y_from_bottom;
            let src_offset = ((src_y as usize) * width as usize + src_x as usize) * 4;
            data[dest_offset..dest_offset + 4]
                .copy_from_slice(&framebuffer[src_offset..src_offset + 4]);
        }
    }
    WebGlReadPixelsResult {
        width: read_width,
        height: read_height,
        data,
    }
}

fn overlay_debug_text(canvas_store: &mut CanvasStore, node_id: u32, width: u32, height: u32) {
    let clip_polygons: [CanvasClipPolygon; 0] = [];
    let paint = CanvasPaintSpec::Color {
        value: "rgba(255, 255, 255, 0.8)".to_string(),
    };
    let style = CanvasTextStyle {
        families: "Arial, sans-serif".to_string(),
        size_px: 12.0,
        weight: 400,
        style: FontStyle::Normal,
        horizontal_scale: 1.0,
        letter_spacing: 0.0,
        word_spacing: 0.0,
        text_align: "left".to_string(),
        text_baseline: "alphabetic".to_string(),
    };
    canvas_store.fill_text(
        node_id,
        width,
        height,
        "WebGL content",
        8.0,
        (height as f32 - 8.0).min(18.0),
        &style,
        &paint,
        1.0,
        None,
        clip_polygons.as_slice(),
        CanvasCompositeOperation::SourceOver,
        CanvasTransform::default(),
    );
}

fn float_to_u8(value: f32) -> u8 {
    if !value.is_finite() {
        return 0;
    }
    (value.clamp(0.0, 1.0) * 255.0).round().clamp(0.0, 255.0) as u8
}

fn default_attrib_state() -> VertexAttribState {
    VertexAttribState {
        buffer_id: 0,
        size: 4,
        data_type: FLOAT,
        normalized: false,
        stride: 0,
        offset: 0,
        enabled: false,
        current_value: [0.0, 0.0, 0.0, 1.0],
    }
}

impl TextureObject {
    fn new() -> Self {
        Self {
            width: 1,
            height: 1,
            data: vec![255, 255, 255, 255],
            min_filter: NEAREST,
            mag_filter: NEAREST,
            wrap_s: CLAMP_TO_EDGE,
            wrap_t: CLAMP_TO_EDGE,
            internal_format: 0x1908,
            mipmaps: Vec::new(),
        }
    }
}

fn compile_shader_source(shader_type: u32, source: &str) -> Result<CompiledShaderSource, String> {
    let stage = if shader_type == FRAGMENT_SHADER {
        ShaderStageTag::Fragment
    } else {
        ShaderStageTag::Vertex
    };
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err("Shader source is empty".to_string());
    }
    if !trimmed.contains("void main") {
        return Err("Missing main() entry point".to_string());
    }
    if !balanced_braces(trimmed) {
        return Err("Unbalanced braces in shader source".to_string());
    }
    let declarations = parse_shader_declarations(trimmed, stage);
    let mut module = naga_compile_module(shader_type, trimmed);
    let mut normalized_source = None;
    if module.is_none() {
        if let Some(normalized) = normalize_legacy_glsl(trimmed, stage, &declarations) {
            module = naga_compile_module(shader_type, normalized.as_str());
            if module.is_some() {
                normalized_source = Some(normalized);
            }
        }
    }
    Ok(CompiledShaderSource {
        declarations,
        module,
        normalized_source,
    })
}

fn naga_compile_module(shader_type: u32, source: &str) -> Option<NagaModule> {
    let stage = if shader_type == FRAGMENT_SHADER {
        NagaShaderStage::Fragment
    } else {
        NagaShaderStage::Vertex
    };
    let mut frontend = NagaFrontend::default();
    let options = NagaOptions::from(stage);
    match frontend.parse(&options, source) {
        Ok(module) => {
            let mut validator =
                NagaValidator::new(NagaValidationFlags::all(), NagaCapabilities::empty());
            if validator.validate(&module).is_ok() {
                Some(module)
            } else {
                None
            }
        }
        Err(_) => None,
    }
}

fn naga_compile_error(shader_type: u32, source: &str) -> Option<String> {
    let stage = if shader_type == FRAGMENT_SHADER {
        NagaShaderStage::Fragment
    } else {
        NagaShaderStage::Vertex
    };
    let mut frontend = NagaFrontend::default();
    let options = NagaOptions::from(stage);
    match frontend.parse(&options, source) {
        Ok(module) => {
            let mut validator =
                NagaValidator::new(NagaValidationFlags::all(), NagaCapabilities::empty());
            validator
                .validate(&module)
                .err()
                .map(|error| error.to_string())
        }
        Err(error) => Some(error.emit_to_string(source)),
    }
}

fn normalize_legacy_glsl(
    source: &str,
    stage: ShaderStageTag,
    declarations: &ShaderDeclarations,
) -> Option<String> {
    let mut normalized = source.to_string();
    normalized = replace_glsl_word(normalized.as_str(), "lowp", "");
    normalized = replace_glsl_word(normalized.as_str(), "mediump", "");
    normalized = replace_glsl_word(normalized.as_str(), "highp", "");

    match stage {
        ShaderStageTag::Vertex => {
            normalized = replace_glsl_word(normalized.as_str(), "attribute", "in");
            normalized = replace_glsl_word(normalized.as_str(), "varying", "out");
        }
        ShaderStageTag::Fragment => {
            normalized = replace_glsl_word(normalized.as_str(), "varying", "in");
            normalized = replace_glsl_word(normalized.as_str(), "gl_FragColor", "_steer_FragColor");
            if normalized.contains("_steer_FragColor")
                && !normalized.contains("out vec4 _steer_FragColor")
            {
                normalized =
                    inject_after_precision(normalized.as_str(), "out vec4 _steer_FragColor;\n");
            }
        }
    }

    normalized = replace_glsl_word(normalized.as_str(), "texture2D", "texture");
    normalized = replace_glsl_word(normalized.as_str(), "textureCube", "texture");
    normalized = replace_glsl_word(normalized.as_str(), "texture2DProj", "textureProj");
    normalized = replace_glsl_word(normalized.as_str(), "textureCubeLodEXT", "textureLod");
    normalized = replace_glsl_word(normalized.as_str(), "texture2DLodEXT", "textureLod");

    if stage == ShaderStageTag::Vertex && declarations.attributes.is_empty() {
        return None;
    }

    Some(rebuild_normalized_glsl(
        normalized.as_str(),
        stage,
        declarations,
    ))
}

fn replace_glsl_word(source: &str, from: &str, to: &str) -> String {
    let mut out = String::with_capacity(source.len() + 32);
    let mut index = 0usize;
    while index < source.len() {
        let tail = &source[index..];
        if tail.starts_with(from) {
            let prev = if index == 0 {
                None
            } else {
                source[..index].chars().next_back()
            };
            let next = source[index + from.len()..].chars().next();
            let prev_ok = prev
                .map(|ch| !(ch.is_ascii_alphanumeric() || ch == '_'))
                .unwrap_or(true);
            let next_ok = next
                .map(|ch| !(ch.is_ascii_alphanumeric() || ch == '_'))
                .unwrap_or(true);
            if prev_ok && next_ok {
                out.push_str(to);
                index += from.len();
                continue;
            }
        }
        let ch = tail.chars().next().unwrap_or_default();
        out.push(ch);
        index += ch.len_utf8();
    }
    out
}

fn inject_after_version(source: &str, text: &str) -> String {
    if let Some(version_end) = source.find('\n') {
        if source[..version_end].trim_start().starts_with("#version") {
            let mut out = String::with_capacity(source.len() + text.len());
            out.push_str(&source[..version_end + 1]);
            out.push_str(text);
            out.push_str(&source[version_end + 1..]);
            return out;
        }
    }
    format!("{text}{source}")
}

fn inject_after_precision(source: &str, text: &str) -> String {
    let mut insert_at = 0usize;
    for (offset, line) in source.split_inclusive('\n').enumerate() {
        let _ = offset;
        let trimmed = line.trim_start();
        if trimmed.starts_with("#version") || trimmed.starts_with("precision ") {
            insert_at += line.len();
            continue;
        }
        break;
    }
    let mut out = String::with_capacity(source.len() + text.len());
    out.push_str(&source[..insert_at]);
    out.push_str(text);
    out.push_str(&source[insert_at..]);
    out
}

fn strip_precision_statements(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    for line in source.lines() {
        if line.trim_start().starts_with("precision ") {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn rebuild_normalized_glsl(
    source: &str,
    stage: ShaderStageTag,
    declarations: &ShaderDeclarations,
) -> String {
    let mut rebuilt = String::from("#version 450\n");
    if stage == ShaderStageTag::Vertex {
        for (index, attribute) in declarations.attributes.iter().enumerate() {
            rebuilt.push_str(
                format!(
                    "layout(location = {index}) in {} {};\n",
                    attribute.ty, attribute.name
                )
                .as_str(),
            );
        }
        for (index, uniform) in declarations.uniforms.iter().enumerate() {
            rebuilt.push_str(
                format!(
                    "layout(set = 0, binding = {index}) uniform {} {};\n",
                    uniform.ty, uniform.name
                )
                .as_str(),
            );
        }
        for (index, varying) in declarations.varyings.iter().enumerate() {
            rebuilt.push_str(
                format!(
                    "layout(location = {index}) out {} {};\n",
                    varying.ty, varying.name
                )
                .as_str(),
            );
        }
    } else {
        for (index, uniform) in declarations.uniforms.iter().enumerate() {
            rebuilt.push_str(
                format!(
                    "layout(set = 0, binding = {index}) uniform {} {};\n",
                    uniform.ty, uniform.name
                )
                .as_str(),
            );
        }
        for (index, varying) in declarations.varyings.iter().enumerate() {
            rebuilt.push_str(
                format!(
                    "layout(location = {index}) in {} {};\n",
                    varying.ty, varying.name
                )
                .as_str(),
            );
        }
        if source.contains("_steer_FragColor") {
            rebuilt.push_str("layout(location = 0) out vec4 _steer_FragColor;\n");
        }
    }
    rebuilt.push_str(strip_interface_declarations_at_toplevel(source).as_str());
    rebuilt
}

fn strip_interface_declarations_at_toplevel(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut brace_depth = 0i32;
    for line in source.lines() {
        let trimmed = line.trim_start();
        let should_strip = brace_depth == 0
            && (trimmed.starts_with("#version")
                || trimmed.starts_with("precision ")
                || trimmed.starts_with("attribute ")
                || trimmed.starts_with("varying ")
                || trimmed.starts_with("uniform ")
                || trimmed.starts_with("in ")
                || trimmed.starts_with("out ")
                || trimmed.starts_with("layout("));
        if !should_strip {
            out.push_str(line);
            out.push('\n');
        }
        for ch in line.chars() {
            match ch {
                '{' => brace_depth += 1,
                '}' => brace_depth -= 1,
                _ => {}
            }
        }
    }
    out
}

fn find_main_entry_point(module: &NagaModule, stage: NagaShaderStage) -> usize {
    module
        .entry_points
        .iter()
        .position(|entry| entry.stage == stage && entry.name == "main")
        .unwrap_or(0)
}

fn parse_shader_declarations(source: &str, stage: ShaderStageTag) -> ShaderDeclarations {
    let stripped = strip_comments(source);
    let prefix = stripped
        .split("void main")
        .next()
        .unwrap_or(stripped.as_str())
        .to_string();
    let mut declarations = ShaderDeclarations {
        stage,
        ..ShaderDeclarations::default()
    };
    for stmt in prefix.split(';') {
        let stmt = stmt.trim();
        if stmt.is_empty() || stmt.starts_with('#') {
            continue;
        }
        let stmt = strip_layout_prefix(stmt);
        if stmt.starts_with("precision ") {
            continue;
        }
        if let Some(rest) = stmt.strip_prefix("attribute ") {
            parse_decl_list(rest, |ty, name| {
                declarations.attributes.push(AttributeDecl { ty, name })
            });
            continue;
        }
        if let Some(rest) = stmt.strip_prefix("in ") {
            if stage == ShaderStageTag::Vertex {
                parse_decl_list(rest, |ty, name| {
                    declarations.attributes.push(AttributeDecl { ty, name })
                });
            } else {
                parse_decl_list(rest, |ty, name| {
                    declarations.varyings.push(VaryingDecl { ty, name })
                });
            }
            continue;
        }
        if let Some(rest) = stmt.strip_prefix("varying ") {
            parse_decl_list(rest, |ty, name| {
                declarations.varyings.push(VaryingDecl { ty, name })
            });
            continue;
        }
        if let Some(rest) = stmt.strip_prefix("out ") {
            if stage == ShaderStageTag::Vertex {
                parse_decl_list(rest, |ty, name| {
                    declarations.varyings.push(VaryingDecl { ty, name })
                });
            }
            continue;
        }
        if let Some(rest) = stmt.strip_prefix("uniform ") {
            parse_decl_list(rest, |ty, name| {
                declarations.uniforms.push(UniformDecl { ty, name })
            });
        }
    }
    declarations
}

fn parse_decl_list(mut text: &str, mut push: impl FnMut(String, String)) {
    text = text.trim();
    if text.is_empty() {
        return;
    }
    let mut parts = text.split_whitespace();
    let Some(ty) = parts.next() else {
        return;
    };
    let names = parts.collect::<Vec<_>>().join(" ");
    for raw_name in names.split(',') {
        let name = raw_name.trim();
        if name.is_empty() {
            continue;
        }
        let name = name
            .split('=')
            .next()
            .unwrap_or(name)
            .trim()
            .split('[')
            .next()
            .unwrap_or(name)
            .trim();
        if !name.is_empty() {
            push(ty.to_string(), name.to_string());
        }
    }
}

fn strip_layout_prefix(text: &str) -> &str {
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("layout") {
        if let Some(end) = rest.find(')') {
            return rest[end + 1..].trim();
        }
    }
    trimmed
}

fn strip_comments(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut chars = source.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '/' && chars.peek() == Some(&'/') {
            chars.next();
            for next in chars.by_ref() {
                if next == '\n' {
                    out.push('\n');
                    break;
                }
            }
            continue;
        }
        if ch == '/' && chars.peek() == Some(&'*') {
            chars.next();
            let mut prev = '\0';
            for next in chars.by_ref() {
                if prev == '*' && next == '/' {
                    break;
                }
                prev = next;
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn balanced_braces(source: &str) -> bool {
    let mut depth = 0i32;
    for ch in source.chars() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth < 0 {
                    return false;
                }
            }
            _ => {}
        }
    }
    depth == 0
}

fn infer_program_semantics(
    vertex: &ShaderDeclarations,
    fragment: &ShaderDeclarations,
    fragment_source: &str,
) -> ProgramSemantics {
    let position_attribute = choose_name(
        vertex.attributes.iter().map(|item| item.name.as_str()),
        &[
            "position",
            "a_position",
            "aPosition",
            "p",
            "pos",
            "vertex",
            "coordinates",
            "coord",
        ],
    )
    .or_else(|| {
        vertex
            .attributes
            .first()
            .map(|attribute| attribute.name.clone())
    });
    let uv_attribute = choose_name(
        vertex.attributes.iter().map(|item| item.name.as_str()),
        &[
            "uv",
            "a_uv",
            "aUv",
            "texcoord",
            "texCoord",
            "aTexCoord",
            "uv0",
        ],
    );
    let color_attribute = choose_name(
        vertex.attributes.iter().map(|item| item.name.as_str()),
        &["color", "a_color", "aColor", "vertexColor", "colour"],
    );
    let uniform_names = vertex
        .uniforms
        .iter()
        .chain(fragment.uniforms.iter())
        .map(|item| item.name.as_str())
        .collect::<Vec<_>>();
    let sampler_uniform = choose_name(
        uniform_names.iter().copied(),
        &[
            "map",
            "u_texture",
            "uTexture",
            "texture",
            "tex",
            "sampler",
            "uSampler",
        ],
    );
    let color_uniform = choose_name(
        uniform_names.iter().copied(),
        &[
            "u_color",
            "uColor",
            "color",
            "diffuse",
            "baseColor",
            "tint",
            "fillColor",
        ],
    );
    let alpha_uniform = choose_name(
        uniform_names.iter().copied(),
        &["opacity", "alpha", "u_alpha", "uAlpha", "u_opacity"],
    );
    ProgramSemantics {
        position_attribute,
        uv_attribute,
        color_attribute,
        sampler_uniform,
        color_uniform,
        alpha_uniform,
        uses_texture: fragment_source.contains("texture2D") || fragment_source.contains("texture("),
        explicit_constant_color: parse_explicit_fragment_color(fragment_source),
        matrix_chain: ordered_matrix_chain(uniform_names.as_slice()),
        ..Default::default()
    }
}

fn choose_name<'a>(
    names: impl IntoIterator<Item = &'a str>,
    candidates: &[&str],
) -> Option<String> {
    let names = names.into_iter().collect::<Vec<_>>();
    for candidate in candidates {
        if let Some(found) = names
            .iter()
            .find(|name| name.eq_ignore_ascii_case(candidate))
        {
            return Some((*found).to_string());
        }
    }
    None
}

fn ordered_matrix_chain(names: &[&str]) -> Vec<String> {
    let mut map = BTreeMap::new();
    for name in names {
        map.insert(name.to_ascii_lowercase(), (*name).to_string());
    }
    let mut result = Vec::new();
    for key in [
        "projectionmatrix",
        "projection",
        "u_projection",
        "u_proj",
        "pmatrix",
    ] {
        if let Some(value) = map.get(key) {
            result.push(value.clone());
        }
    }
    for key in ["viewmatrix", "u_view", "view"] {
        if let Some(value) = map.get(key) {
            result.push(value.clone());
        }
    }
    for key in [
        "modelviewmatrix",
        "modelmatrix",
        "u_model",
        "model",
        "worldmatrix",
    ] {
        if let Some(value) = map.get(key) {
            result.push(value.clone());
        }
    }
    if result.is_empty() {
        for key in ["mvp", "mvpmatrix", "u_matrix", "matrix", "transform", "m"] {
            if let Some(value) = map.get(key) {
                result.push(value.clone());
                break;
            }
        }
    }
    result
}

fn parse_explicit_fragment_color(source: &str) -> Option<[f32; 4]> {
    let target = source
        .find("gl_FragColor")
        .or_else(|| source.find("fragColor"))?;
    let tail = &source[target..];
    let vec_start = tail.find("vec4(")?;
    let inner = &tail[vec_start + 5..];
    let end = inner.find(')')?;
    let args = inner[..end].split(',').map(str::trim).collect::<Vec<_>>();
    if args.len() == 1 {
        let value = parse_shader_number(args[0])?;
        return Some([value, value, value, value]);
    }
    if args.len() != 4 {
        return None;
    }
    Some([
        parse_shader_number(args[0])?,
        parse_shader_number(args[1])?,
        parse_shader_number(args[2])?,
        parse_shader_number(args[3])?,
    ])
}

fn parse_shader_number(text: &str) -> Option<f32> {
    let text = text.trim().trim_end_matches('f');
    text.parse::<f32>().ok()
}

fn normalize_rgba_pixels(width: u32, height: u32, data: Vec<u8>) -> Vec<u8> {
    let expected = (width as usize) * (height as usize) * 4;
    if data.len() == expected {
        return data;
    }
    let mut normalized = vec![0; expected];
    let copy_len = expected.min(data.len());
    normalized[..copy_len].copy_from_slice(&data[..copy_len]);
    normalized
}

fn generate_mip_chain(width: u32, height: u32, base: &[u8]) -> Vec<TextureLevel> {
    let mut result = Vec::new();
    let mut current_width = width;
    let mut current_height = height;
    let mut current = base.to_vec();
    while current_width > 1 || current_height > 1 {
        let next_width = (current_width / 2).max(1);
        let next_height = (current_height / 2).max(1);
        let mut next = vec![0; (next_width * next_height * 4) as usize];
        for y in 0..next_height as usize {
            for x in 0..next_width as usize {
                let mut accum = [0u32; 4];
                let mut count = 0u32;
                for oy in 0..2 {
                    for ox in 0..2 {
                        let sx = (x * 2 + ox).min(current_width as usize - 1);
                        let sy = (y * 2 + oy).min(current_height as usize - 1);
                        let src = (sy * current_width as usize + sx) * 4;
                        for channel in 0..4 {
                            accum[channel] += current[src + channel] as u32;
                        }
                        count += 1;
                    }
                }
                let dst = (y * next_width as usize + x) * 4;
                for channel in 0..4 {
                    next[dst + channel] = (accum[channel] / count) as u8;
                }
            }
        }
        result.push(TextureLevel {
            width: next_width,
            height: next_height,
            data: next.clone(),
        });
        current_width = next_width;
        current_height = next_height;
        current = next;
    }
    result
}

fn fetch_indices(
    vao: &VertexArrayObject,
    buffers: &HashMap<u32, BufferObject>,
    index_type: u32,
    offset: i32,
    count: i32,
) -> Option<Vec<i32>> {
    let buffer = buffers.get(&vao.element_array_buffer)?;
    let offset = offset.max(0) as usize;
    let count = count.max(0) as usize;
    let mut out = Vec::with_capacity(count);
    match index_type {
        UNSIGNED_BYTE => {
            let end = offset + count;
            if end > buffer.data.len() {
                return None;
            }
            for value in &buffer.data[offset..end] {
                out.push(*value as i32);
            }
        }
        UNSIGNED_SHORT => {
            let end = offset + count * 2;
            if end > buffer.data.len() {
                return None;
            }
            for chunk in buffer.data[offset..end].chunks_exact(2) {
                out.push(u16::from_le_bytes([chunk[0], chunk[1]]) as i32);
            }
        }
        UNSIGNED_INT => {
            let end = offset + count * 4;
            if end > buffer.data.len() {
                return None;
            }
            for chunk in buffer.data[offset..end].chunks_exact(4) {
                out.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as i32);
            }
        }
        _ => return None,
    }
    Some(out)
}

fn build_vertex_outputs(
    vertex_index: usize,
    program: &ProgramObject,
    vao: &VertexArrayObject,
    buffers: &HashMap<u32, BufferObject>,
) -> VertexOutputs {
    if let Some(executable) = &program.executable {
        if let Some(outputs) =
            execute_vertex_shader(executable, program, vertex_index, vao, buffers)
        {
            return outputs;
        }
    }
    build_vertex_outputs_heuristic(vertex_index, program, vao, buffers)
}

fn build_vertex_outputs_heuristic(
    vertex_index: usize,
    program: &ProgramObject,
    vao: &VertexArrayObject,
    buffers: &HashMap<u32, BufferObject>,
) -> VertexOutputs {
    let mut position = [0.0, 0.0, 0.0, 1.0];
    if let Some(name) = &program.semantics.position_attribute {
        if let Some(location) = program.attribute_locations.get(name) {
            position = fetch_attribute(location.to_owned() as u32, vertex_index, vao, buffers);
            if attribute_component_count(location.to_owned() as u32, vao) == 2 {
                position[2] = 0.0;
                position[3] = 1.0;
            } else if attribute_component_count(location.to_owned() as u32, vao) == 3 {
                position[3] = 1.0;
            }
        }
    }

    let mut clip_position = position;
    for name in program.semantics.matrix_chain.iter().rev() {
        if let Some(matrix) = uniform_as_mat4(program, name.as_str()) {
            clip_position = mul_mat4_vec4(matrix, clip_position);
        }
    }

    let uv = program
        .semantics
        .uv_attribute
        .as_ref()
        .and_then(|name| program.attribute_locations.get(name))
        .map(|location| {
            let value = fetch_attribute(*location as u32, vertex_index, vao, buffers);
            [value[0], value[1]]
        });

    let color = if let Some(name) = &program.semantics.color_attribute {
        program.attribute_locations.get(name).map(|location| {
            let mut value = fetch_attribute(*location as u32, vertex_index, vao, buffers);
            if attribute_component_count(*location as u32, vao) == 3 {
                value[3] = 1.0;
            }
            value
        })
    } else {
        None
    };

    let mut varyings_by_name = HashMap::new();
    let mut varyings_by_location = HashMap::new();
    if let Some(uv) = uv {
        varyings_by_name.insert(
            "uv".to_string(),
            ShaderValue::Vector(vec![ShaderScalar::Float(uv[0]), ShaderScalar::Float(uv[1])]),
        );
    }
    if let Some(color) = color {
        varyings_by_name.insert(
            "color".to_string(),
            ShaderValue::Vector(
                color
                    .into_iter()
                    .map(ShaderScalar::Float)
                    .collect::<Vec<_>>(),
            ),
        );
        varyings_by_location.insert(
            0,
            ShaderValue::Vector(
                color
                    .into_iter()
                    .map(ShaderScalar::Float)
                    .collect::<Vec<_>>(),
            ),
        );
    }

    VertexOutputs {
        clip_position,
        point_size: 1.0,
        varyings_by_location,
        varyings_by_name,
    }
}

fn attribute_component_count(index: u32, vao: &VertexArrayObject) -> i32 {
    vao.attributes
        .get(&index)
        .map(|attrib| attrib.size)
        .unwrap_or(4)
}

fn fetch_attribute(
    index: u32,
    vertex_index: usize,
    vao: &VertexArrayObject,
    buffers: &HashMap<u32, BufferObject>,
) -> [f32; 4] {
    let Some(attrib) = vao.attributes.get(&index) else {
        return [0.0, 0.0, 0.0, 1.0];
    };
    if !attrib.enabled || attrib.buffer_id == 0 {
        return attrib.current_value;
    }
    let Some(buffer) = buffers.get(&attrib.buffer_id) else {
        return attrib.current_value;
    };
    let component_bytes = bytes_per_component(attrib.data_type).unwrap_or(4);
    let stride = if attrib.stride > 0 {
        attrib.stride as usize
    } else {
        attrib.size as usize * component_bytes
    };
    let base = attrib.offset.max(0) as usize + vertex_index * stride;
    let mut out = attrib.current_value;
    for (component, slot) in out.iter_mut().enumerate().take(attrib.size as usize) {
        let start = base + component * component_bytes;
        if start + component_bytes > buffer.data.len() {
            break;
        }
        *slot = read_component(
            &buffer.data[start..start + component_bytes],
            attrib.data_type,
            attrib.normalized,
        );
    }
    out
}

fn bytes_per_component(data_type: u32) -> Option<usize> {
    match data_type {
        BYTE | UNSIGNED_BYTE => Some(1),
        SHORT | UNSIGNED_SHORT => Some(2),
        FLOAT | INT | UNSIGNED_INT => Some(4),
        _ => None,
    }
}

fn read_component(bytes: &[u8], data_type: u32, normalized: bool) -> f32 {
    match data_type {
        FLOAT => f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
        BYTE => {
            let value = bytes[0] as i8;
            if normalized {
                (value as f32 / 127.0).max(-1.0)
            } else {
                value as f32
            }
        }
        UNSIGNED_BYTE => {
            let value = bytes[0];
            if normalized {
                value as f32 / 255.0
            } else {
                value as f32
            }
        }
        SHORT => {
            let value = i16::from_le_bytes([bytes[0], bytes[1]]);
            if normalized {
                (value as f32 / 32767.0).max(-1.0)
            } else {
                value as f32
            }
        }
        UNSIGNED_SHORT => {
            let value = u16::from_le_bytes([bytes[0], bytes[1]]);
            if normalized {
                value as f32 / 65535.0
            } else {
                value as f32
            }
        }
        INT => i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32,
        UNSIGNED_INT => u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32,
        _ => 0.0,
    }
}

fn uniform_as_mat4(program: &ProgramObject, name: &str) -> Option<[f32; 16]> {
    let UniformValue::Float(values) = program.uniform_values.get(name)? else {
        return None;
    };
    if values.len() < 16 {
        return None;
    }
    let mut out = [0.0; 16];
    out.copy_from_slice(&values[..16]);
    Some(out)
}

fn uniform_as_color(program: &ProgramObject, name: &str) -> Option<[f32; 4]> {
    match program.uniform_values.get(name)? {
        UniformValue::Float(values) => match values.len() {
            1 => Some([values[0], values[0], values[0], values[0]]),
            3 => Some([values[0], values[1], values[2], 1.0]),
            4.. => Some([values[0], values[1], values[2], values[3]]),
            _ => None,
        },
        UniformValue::Int(values) => values.first().map(|value| {
            let value = *value as f32;
            [value, value, value, value]
        }),
    }
}

fn uniform_as_texture_unit(program: &ProgramObject, name: &str) -> Option<usize> {
    match program.uniform_values.get(name)? {
        UniformValue::Int(values) => values.first().copied().map(|value| value.max(0) as usize),
        UniformValue::Float(values) => values.first().copied().map(|value| value.max(0.0) as usize),
    }
}

fn assemble_triangles(mode: u32, vertices: &[VertexOutputs]) -> Vec<[VertexOutputs; 3]> {
    let mut out = Vec::new();
    match mode {
        TRIANGLES => {
            for chunk in vertices.chunks_exact(3) {
                out.push([chunk[0].clone(), chunk[1].clone(), chunk[2].clone()]);
            }
        }
        TRIANGLE_STRIP => {
            if vertices.len() < 3 {
                return out;
            }
            for index in 0..vertices.len() - 2 {
                if index % 2 == 0 {
                    out.push([
                        vertices[index].clone(),
                        vertices[index + 1].clone(),
                        vertices[index + 2].clone(),
                    ]);
                } else {
                    out.push([
                        vertices[index + 1].clone(),
                        vertices[index].clone(),
                        vertices[index + 2].clone(),
                    ]);
                }
            }
        }
        TRIANGLE_FAN => {
            if vertices.len() < 3 {
                return out;
            }
            let first = vertices[0].clone();
            for index in 1..vertices.len() - 1 {
                out.push([
                    first.clone(),
                    vertices[index].clone(),
                    vertices[index + 1].clone(),
                ]);
            }
        }
        _ => {}
    }
    out
}

fn assemble_lines(mode: u32, vertices: &[VertexOutputs]) -> Vec<[VertexOutputs; 2]> {
    let mut out = Vec::new();
    match mode {
        LINES => {
            for chunk in vertices.chunks_exact(2) {
                out.push([chunk[0].clone(), chunk[1].clone()]);
            }
        }
        LINE_STRIP => {
            for index in 0..vertices.len().saturating_sub(1) {
                out.push([vertices[index].clone(), vertices[index + 1].clone()]);
            }
        }
        LINE_LOOP => {
            for index in 0..vertices.len().saturating_sub(1) {
                out.push([vertices[index].clone(), vertices[index + 1].clone()]);
            }
            if vertices.len() > 1 {
                out.push([vertices[vertices.len() - 1].clone(), vertices[0].clone()]);
            }
        }
        _ => {}
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn rasterize_triangle(
    triangle: [VertexOutputs; 3],
    program: &ProgramObject,
    textures: &HashMap<u32, TextureObject>,
    texture_units: &[TextureUnitState],
    viewport: [i32; 4],
    scissor: Option<PixelRect>,
    depth_test: bool,
    depth_func: u32,
    depth_mask: bool,
    blend: bool,
    blend_src_rgb: u32,
    blend_dst_rgb: u32,
    blend_src_alpha: u32,
    blend_dst_alpha: u32,
    blend_equation_rgb: u32,
    blend_equation_alpha: u32,
    color_mask: [bool; 4],
    cull_face: bool,
    cull_face_mode: u32,
    front_face: u32,
    stencil_test: bool,
    stencil_front: StencilFaceState,
    stencil_back: StencilFaceState,
    framebuffer_width: u32,
    framebuffer_height: u32,
    framebuffer: &mut [u8],
    depth_buffer: &mut [f32],
    stencil_buffer: &mut [u8],
) {
    let mut projected = [[0.0; 7]; 3];
    for (index, vertex) in triangle.iter().enumerate() {
        let w = if vertex.clip_position[3].abs() < 1e-6 {
            return;
        } else {
            vertex.clip_position[3]
        };
        let ndc_x = vertex.clip_position[0] / w;
        let ndc_y = vertex.clip_position[1] / w;
        let ndc_z = vertex.clip_position[2] / w;
        let screen_x = viewport[0] as f32 + (ndc_x * 0.5 + 0.5) * viewport[2] as f32;
        let screen_y_bottom = viewport[1] as f32 + (ndc_y * 0.5 + 0.5) * viewport[3] as f32;
        let screen_y = framebuffer_height as f32 - screen_y_bottom;
        projected[index] = [
            screen_x,
            screen_y,
            ndc_z * 0.5 + 0.5,
            1.0 / w,
            ndc_x,
            ndc_y,
            ndc_z,
        ];
    }

    let area = edge(projected[0], projected[1], projected[2][0], projected[2][1]);
    if area.abs() < 1e-6 {
        return;
    }
    let front_facing = if front_face == CW {
        area < 0.0
    } else {
        area > 0.0
    };
    if cull_face
        && ((cull_face_mode == BACK && !front_facing) || (cull_face_mode == FRONT && front_facing))
    {
        return;
    }

    let min_x = projected
        .iter()
        .map(|vertex| vertex[0])
        .fold(f32::INFINITY, f32::min)
        .floor()
        .max(0.0) as i32;
    let max_x = projected
        .iter()
        .map(|vertex| vertex[0])
        .fold(f32::NEG_INFINITY, f32::max)
        .ceil()
        .min(framebuffer_width as f32 - 1.0) as i32;
    let min_y = projected
        .iter()
        .map(|vertex| vertex[1])
        .fold(f32::INFINITY, f32::min)
        .floor()
        .max(0.0) as i32;
    let max_y = projected
        .iter()
        .map(|vertex| vertex[1])
        .fold(f32::NEG_INFINITY, f32::max)
        .ceil()
        .min(framebuffer_height as f32 - 1.0) as i32;

    for py in min_y..=max_y {
        for px in min_x..=max_x {
            if let Some(rect) = scissor {
                if px < rect.x0 as i32
                    || px >= rect.x1 as i32
                    || py < rect.y0 as i32
                    || py >= rect.y1 as i32
                {
                    continue;
                }
            }
            let sample_x = px as f32 + 0.5;
            let sample_y = py as f32 + 0.5;
            let w0 = edge(projected[1], projected[2], sample_x, sample_y) / area;
            let w1 = edge(projected[2], projected[0], sample_x, sample_y) / area;
            let w2 = edge(projected[0], projected[1], sample_x, sample_y) / area;
            if w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5 {
                continue;
            }
            let inv_w = w0 * projected[0][3] + w1 * projected[1][3] + w2 * projected[2][3];
            if inv_w.abs() < 1e-6 {
                continue;
            }
            let depth = (w0 * projected[0][2] * projected[0][3]
                + w1 * projected[1][2] * projected[1][3]
                + w2 * projected[2][2] * projected[2][3])
                / inv_w;

            let src = shade_fragment(
                program,
                textures,
                texture_units,
                &triangle,
                [w0, w1, w2],
                [projected[0][3], projected[1][3], projected[2][3]],
                inv_w,
                [sample_x, framebuffer_height as f32 - sample_y, depth, 1.0],
                front_facing,
            );
            write_fragment_pixel(
                px,
                py,
                depth,
                src,
                scissor,
                depth_test,
                depth_func,
                depth_mask,
                blend,
                blend_src_rgb,
                blend_dst_rgb,
                blend_src_alpha,
                blend_dst_alpha,
                blend_equation_rgb,
                blend_equation_alpha,
                color_mask,
                stencil_test,
                stencil_front,
                stencil_back,
                front_facing,
                framebuffer_width,
                framebuffer_height,
                framebuffer,
                depth_buffer,
                stencil_buffer,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn rasterize_line(
    line: [VertexOutputs; 2],
    program: &ProgramObject,
    textures: &HashMap<u32, TextureObject>,
    texture_units: &[TextureUnitState],
    viewport: [i32; 4],
    scissor: Option<PixelRect>,
    depth_test: bool,
    depth_func: u32,
    depth_mask: bool,
    blend: bool,
    blend_src_rgb: u32,
    blend_dst_rgb: u32,
    blend_src_alpha: u32,
    blend_dst_alpha: u32,
    blend_equation_rgb: u32,
    blend_equation_alpha: u32,
    color_mask: [bool; 4],
    line_width: f32,
    stencil_test: bool,
    stencil_front: StencilFaceState,
    stencil_back: StencilFaceState,
    framebuffer_width: u32,
    framebuffer_height: u32,
    framebuffer: &mut [u8],
    depth_buffer: &mut [f32],
    stencil_buffer: &mut [u8],
) {
    let Some(start) = project_vertex(line[0].clip_position, viewport, framebuffer_height) else {
        return;
    };
    let Some(end) = project_vertex(line[1].clip_position, viewport, framebuffer_height) else {
        return;
    };
    let dx = end[0] - start[0];
    let dy = end[1] - start[1];
    let steps = dx.abs().max(dy.abs()).ceil().max(1.0) as i32;
    let half_width = (line_width.max(1.0) * 0.5).max(0.5);
    for step in 0..=steps {
        let t = if steps == 0 {
            0.0
        } else {
            step as f32 / steps as f32
        };
        let x = start[0] + dx * t;
        let y = start[1] + dy * t;
        let depth = start[2] + (end[2] - start[2]) * t;
        let inv_w = start[3] + (end[3] - start[3]) * t;
        let mut input = FragmentInputState {
            frag_coord: [x, framebuffer_height as f32 - y, depth, 1.0],
            point_coord: [0.5, 0.5],
            front_facing: true,
            ..FragmentInputState::default()
        };
        populate_line_inputs(&line, t, input.frag_coord, inv_w, &mut input);
        let color = shade_fragment_from_input(program, textures, texture_units, input);
        let min_x = (x - half_width).floor() as i32;
        let max_x = (x + half_width).ceil() as i32;
        let min_y = (y - half_width).floor() as i32;
        let max_y = (y + half_width).ceil() as i32;
        for py in min_y..=max_y {
            for px in min_x..=max_x {
                write_fragment_pixel(
                    px,
                    py,
                    depth,
                    color,
                    scissor,
                    depth_test,
                    depth_func,
                    depth_mask,
                    blend,
                    blend_src_rgb,
                    blend_dst_rgb,
                    blend_src_alpha,
                    blend_dst_alpha,
                    blend_equation_rgb,
                    blend_equation_alpha,
                    color_mask,
                    stencil_test,
                    stencil_front,
                    stencil_back,
                    true,
                    framebuffer_width,
                    framebuffer_height,
                    framebuffer,
                    depth_buffer,
                    stencil_buffer,
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn rasterize_point(
    point: VertexOutputs,
    program: &ProgramObject,
    textures: &HashMap<u32, TextureObject>,
    texture_units: &[TextureUnitState],
    viewport: [i32; 4],
    scissor: Option<PixelRect>,
    depth_test: bool,
    depth_func: u32,
    depth_mask: bool,
    blend: bool,
    blend_src_rgb: u32,
    blend_dst_rgb: u32,
    blend_src_alpha: u32,
    blend_dst_alpha: u32,
    blend_equation_rgb: u32,
    blend_equation_alpha: u32,
    color_mask: [bool; 4],
    stencil_test: bool,
    stencil_front: StencilFaceState,
    stencil_back: StencilFaceState,
    framebuffer_width: u32,
    framebuffer_height: u32,
    framebuffer: &mut [u8],
    depth_buffer: &mut [f32],
    stencil_buffer: &mut [u8],
) {
    let Some(projected) = project_vertex(point.clip_position, viewport, framebuffer_height) else {
        return;
    };
    let size = point.point_size.max(1.0);
    let half = (size * 0.5).max(0.5);
    let min_x = (projected[0] - half).floor() as i32;
    let max_x = (projected[0] + half).ceil() as i32;
    let min_y = (projected[1] - half).floor() as i32;
    let max_y = (projected[1] + half).ceil() as i32;
    for py in min_y..=max_y {
        for px in min_x..=max_x {
            let point_coord = [
                ((px as f32 + 0.5) - (projected[0] - half)) / size.max(1.0),
                ((py as f32 + 0.5) - (projected[1] - half)) / size.max(1.0),
            ];
            let mut input = FragmentInputState {
                frag_coord: [
                    px as f32 + 0.5,
                    framebuffer_height as f32 - (py as f32 + 0.5),
                    projected[2],
                    1.0,
                ],
                point_coord,
                front_facing: true,
                ..FragmentInputState::default()
            };
            input.varyings_by_location = point.varyings_by_location.clone();
            input.varyings_by_name = point.varyings_by_name.clone();
            let color = shade_fragment_from_input(program, textures, texture_units, input);
            write_fragment_pixel(
                px,
                py,
                projected[2],
                color,
                scissor,
                depth_test,
                depth_func,
                depth_mask,
                blend,
                blend_src_rgb,
                blend_dst_rgb,
                blend_src_alpha,
                blend_dst_alpha,
                blend_equation_rgb,
                blend_equation_alpha,
                color_mask,
                stencil_test,
                stencil_front,
                stencil_back,
                true,
                framebuffer_width,
                framebuffer_height,
                framebuffer,
                depth_buffer,
                stencil_buffer,
            );
        }
    }
}

fn project_vertex(
    clip_position: [f32; 4],
    viewport: [i32; 4],
    framebuffer_height: u32,
) -> Option<[f32; 4]> {
    if clip_position[3].abs() < 1e-6 {
        return None;
    }
    let w = clip_position[3];
    let ndc_x = clip_position[0] / w;
    let ndc_y = clip_position[1] / w;
    let ndc_z = clip_position[2] / w;
    let screen_x = viewport[0] as f32 + (ndc_x * 0.5 + 0.5) * viewport[2] as f32;
    let screen_y_bottom = viewport[1] as f32 + (ndc_y * 0.5 + 0.5) * viewport[3] as f32;
    let screen_y = framebuffer_height as f32 - screen_y_bottom;
    Some([screen_x, screen_y, ndc_z * 0.5 + 0.5, 1.0 / w])
}

fn populate_line_inputs(
    line: &[VertexOutputs; 2],
    t: f32,
    frag_coord: [f32; 4],
    inv_w: f32,
    input: &mut FragmentInputState,
) {
    for (name, start) in &line[0].varyings_by_name {
        if let Some(end) = line[1].varyings_by_name.get(name) {
            input.varyings_by_name.insert(
                name.clone(),
                interpolate_line_value(
                    start,
                    end,
                    t,
                    line[0].clip_position[3],
                    line[1].clip_position[3],
                    inv_w,
                ),
            );
        }
    }
    for (location, start) in &line[0].varyings_by_location {
        if let Some(end) = line[1].varyings_by_location.get(location) {
            input.varyings_by_location.insert(
                *location,
                interpolate_line_value(
                    start,
                    end,
                    t,
                    line[0].clip_position[3],
                    line[1].clip_position[3],
                    inv_w,
                ),
            );
        }
    }
    input.frag_coord = frag_coord;
}

fn interpolate_line_value(
    start: &ShaderValue,
    end: &ShaderValue,
    t: f32,
    w0: f32,
    w1: f32,
    inv_w_sum: f32,
) -> ShaderValue {
    let inv0 = if w0.abs() < 1e-6 { 0.0 } else { 1.0 / w0 };
    let inv1 = if w1.abs() < 1e-6 { 0.0 } else { 1.0 / w1 };
    interpolate_shader_value(
        start,
        end,
        end,
        [1.0 - t, t, 0.0],
        [inv0, inv1, 0.0],
        inv_w_sum.max(1e-6),
    )
}

#[allow(clippy::too_many_arguments)]
fn write_fragment_pixel(
    px: i32,
    py: i32,
    depth: f32,
    src: [f32; 4],
    scissor: Option<PixelRect>,
    depth_test: bool,
    depth_func: u32,
    depth_mask: bool,
    blend: bool,
    blend_src_rgb: u32,
    blend_dst_rgb: u32,
    blend_src_alpha: u32,
    blend_dst_alpha: u32,
    blend_equation_rgb: u32,
    blend_equation_alpha: u32,
    color_mask: [bool; 4],
    stencil_test: bool,
    stencil_front: StencilFaceState,
    stencil_back: StencilFaceState,
    front_facing: bool,
    framebuffer_width: u32,
    framebuffer_height: u32,
    framebuffer: &mut [u8],
    depth_buffer: &mut [f32],
    stencil_buffer: &mut [u8],
) {
    if px < 0 || py < 0 || px >= framebuffer_width as i32 || py >= framebuffer_height as i32 {
        return;
    }
    if let Some(rect) = scissor {
        if px < rect.x0 as i32
            || px >= rect.x1 as i32
            || py < rect.y0 as i32
            || py >= rect.y1 as i32
        {
            return;
        }
    }
    let pixel_index = py as usize * framebuffer_width as usize + px as usize;
    let stencil_state = if front_facing {
        stencil_front
    } else {
        stencil_back
    };
    let stored_stencil = stencil_buffer[pixel_index];
    if stencil_test
        && !passes_stencil(
            stencil_state.func,
            stencil_state.reference,
            stencil_state.value_mask,
            stored_stencil,
        )
    {
        stencil_buffer[pixel_index] = apply_stencil_op(
            stencil_state.fail_op,
            stored_stencil,
            stencil_state.reference,
            stencil_state.write_mask,
        );
        return;
    }
    if depth_test && !passes_depth(depth_func, depth, depth_buffer[pixel_index]) {
        if stencil_test {
            stencil_buffer[pixel_index] = apply_stencil_op(
                stencil_state.depth_fail_op,
                stored_stencil,
                stencil_state.reference,
                stencil_state.write_mask,
            );
        }
        return;
    }
    let dst_offset = pixel_index * 4;
    let dst = [
        framebuffer[dst_offset] as f32 / 255.0,
        framebuffer[dst_offset + 1] as f32 / 255.0,
        framebuffer[dst_offset + 2] as f32 / 255.0,
        framebuffer[dst_offset + 3] as f32 / 255.0,
    ];
    let final_color = if blend {
        blend_colors(
            src,
            dst,
            blend_src_rgb,
            blend_dst_rgb,
            blend_src_alpha,
            blend_dst_alpha,
            blend_equation_rgb,
            blend_equation_alpha,
        )
    } else {
        src
    };
    if stencil_test {
        stencil_buffer[pixel_index] = apply_stencil_op(
            stencil_state.pass_op,
            stored_stencil,
            stencil_state.reference,
            stencil_state.write_mask,
        );
    }
    if depth_mask {
        depth_buffer[pixel_index] = depth;
    }
    if color_mask[0] {
        framebuffer[dst_offset] = float_to_u8(final_color[0]);
    }
    if color_mask[1] {
        framebuffer[dst_offset + 1] = float_to_u8(final_color[1]);
    }
    if color_mask[2] {
        framebuffer[dst_offset + 2] = float_to_u8(final_color[2]);
    }
    if color_mask[3] {
        framebuffer[dst_offset + 3] = float_to_u8(final_color[3]);
    }
}

fn edge(a: [f32; 7], b: [f32; 7], x: f32, y: f32) -> f32 {
    (x - a[0]) * (b[1] - a[1]) - (y - a[1]) * (b[0] - a[0])
}

fn passes_depth(func: u32, incoming: f32, stored: f32) -> bool {
    match func {
        NEVER => false,
        LESS => incoming < stored,
        LEQUAL => incoming <= stored,
        GREATER => incoming > stored,
        GEQUAL => incoming >= stored,
        EQUAL => (incoming - stored).abs() < 1e-6,
        NOTEQUAL => (incoming - stored).abs() >= 1e-6,
        ALWAYS => true,
        _ => incoming < stored,
    }
}

fn passes_stencil(func: u32, reference: i32, mask: u32, stored: u8) -> bool {
    let mask = (mask & 0xFF) as u8;
    let reference = (reference as u32 & 0xFF) as u8 & mask;
    let stored = stored & mask;
    match func {
        NEVER => false,
        LESS => reference < stored,
        LEQUAL => reference <= stored,
        GREATER => reference > stored,
        GEQUAL => reference >= stored,
        EQUAL => reference == stored,
        NOTEQUAL => reference != stored,
        ALWAYS => true,
        _ => reference == stored,
    }
}

fn apply_stencil_op(op: u32, stored: u8, reference: i32, write_mask: u32) -> u8 {
    let next = match op {
        KEEP => stored,
        ZERO => 0,
        REPLACE => (reference as u32 & 0xFF) as u8,
        INCR => stored.saturating_add(1),
        DECR => stored.saturating_sub(1),
        INVERT => !stored,
        INCR_WRAP => stored.wrapping_add(1),
        DECR_WRAP => stored.wrapping_sub(1),
        _ => stored,
    };
    let write_mask = (write_mask & 0xFF) as u8;
    (stored & !write_mask) | (next & write_mask)
}

fn interpolate_uv(
    triangle: &[VertexOutputs; 3],
    bary: [f32; 3],
    inv_ws: [f32; 3],
    inv_w_sum: f32,
) -> Option<[f32; 2]> {
    let uv0 = shader_value_to_vec_f32(triangle[0].varyings_by_name.get("uv")?, 2)?;
    let uv1 = shader_value_to_vec_f32(triangle[1].varyings_by_name.get("uv")?, 2)?;
    let uv2 = shader_value_to_vec_f32(triangle[2].varyings_by_name.get("uv")?, 2)?;
    Some([
        (bary[0] * uv0[0] * inv_ws[0]
            + bary[1] * uv1[0] * inv_ws[1]
            + bary[2] * uv2[0] * inv_ws[2])
            / inv_w_sum,
        (bary[0] * uv0[1] * inv_ws[0]
            + bary[1] * uv1[1] * inv_ws[1]
            + bary[2] * uv2[1] * inv_ws[2])
            / inv_w_sum,
    ])
}

fn interpolate_color(
    triangle: &[VertexOutputs; 3],
    bary: [f32; 3],
    inv_ws: [f32; 3],
    inv_w_sum: f32,
) -> Option<[f32; 4]> {
    let color0 = shader_value_to_vec_f32(
        triangle[0]
            .varyings_by_name
            .get("color")
            .or_else(|| triangle[0].varyings_by_location.get(&0))?,
        4,
    )?;
    let color1 = shader_value_to_vec_f32(
        triangle[1]
            .varyings_by_name
            .get("color")
            .or_else(|| triangle[1].varyings_by_location.get(&0))?,
        4,
    )?;
    let color2 = shader_value_to_vec_f32(
        triangle[2]
            .varyings_by_name
            .get("color")
            .or_else(|| triangle[2].varyings_by_location.get(&0))?,
        4,
    )?;
    let mut out = [0.0; 4];
    for channel in 0..4 {
        out[channel] = (bary[0] * color0[channel] * inv_ws[0]
            + bary[1] * color1[channel] * inv_ws[1]
            + bary[2] * color2[channel] * inv_ws[2])
            / inv_w_sum;
    }
    Some(out)
}

fn shade_fragment(
    program: &ProgramObject,
    textures: &HashMap<u32, TextureObject>,
    texture_units: &[TextureUnitState],
    triangle: &[VertexOutputs; 3],
    bary: [f32; 3],
    inv_ws: [f32; 3],
    inv_w_sum: f32,
    frag_coord: [f32; 4],
    front_facing: bool,
) -> [f32; 4] {
    let input = if let Some(executable) = &program.executable {
        build_fragment_input_state(
            &executable.fragment,
            triangle,
            bary,
            inv_ws,
            inv_w_sum,
            frag_coord,
            front_facing,
        )
    } else {
        let mut input = FragmentInputState {
            frag_coord,
            point_coord: [0.5, 0.5],
            front_facing,
            ..FragmentInputState::default()
        };
        if let Some(uv) = interpolate_uv(triangle, bary, inv_ws, inv_w_sum) {
            input.varyings_by_name.insert(
                "uv".to_string(),
                ShaderValue::Vector(vec![ShaderScalar::Float(uv[0]), ShaderScalar::Float(uv[1])]),
            );
        }
        if let Some(color) = interpolate_color(triangle, bary, inv_ws, inv_w_sum) {
            input.varyings_by_name.insert(
                "color".to_string(),
                ShaderValue::Vector(
                    color
                        .into_iter()
                        .map(ShaderScalar::Float)
                        .collect::<Vec<_>>(),
                ),
            );
            input.varyings_by_location.insert(
                0,
                ShaderValue::Vector(
                    color
                        .into_iter()
                        .map(ShaderScalar::Float)
                        .collect::<Vec<_>>(),
                ),
            );
        }
        input
    };
    shade_fragment_from_input(program, textures, texture_units, input)
}

fn shade_fragment_from_input(
    program: &ProgramObject,
    textures: &HashMap<u32, TextureObject>,
    texture_units: &[TextureUnitState],
    input: FragmentInputState,
) -> [f32; 4] {
    if let Some(executable) = &program.executable {
        if let Some(color) =
            execute_fragment_shader(executable, program, textures, texture_units, input.clone())
        {
            return color.map(|component| component.clamp(0.0, 1.0));
        }
    }

    let uv = input
        .varyings_by_name
        .get("uv")
        .and_then(|value| shader_value_to_vec_f32(value, 2))
        .map(|uv| [uv[0], uv[1]]);
    let varying_color = input
        .varyings_by_name
        .get("color")
        .or_else(|| input.varyings_by_location.get(&0))
        .and_then(|value| shader_value_to_vec4(value.clone()));
    shade_fragment_heuristic(program, textures, texture_units, uv, varying_color)
}

fn shade_fragment_heuristic(
    program: &ProgramObject,
    textures: &HashMap<u32, TextureObject>,
    texture_units: &[TextureUnitState],
    uv: Option<[f32; 2]>,
    varying_color: Option<[f32; 4]>,
) -> [f32; 4] {
    let mut color = program
        .semantics
        .explicit_constant_color
        .unwrap_or([1.0, 1.0, 1.0, 1.0]);
    if program.semantics.uses_texture {
        let unit = program
            .semantics
            .sampler_uniform
            .as_ref()
            .and_then(|name| uniform_as_texture_unit(program, name.as_str()))
            .unwrap_or(0);
        if let Some(texture_id) = texture_units.get(unit).map(|entry| entry.bound_2d) {
            if let Some(texture) = textures.get(&texture_id) {
                color = sample_texture(texture, uv.unwrap_or([0.0, 0.0]));
            }
        }
    }
    if let Some(varying_color) = varying_color {
        color = mul_color(color, varying_color);
    }
    if let Some(name) = &program.semantics.color_uniform {
        if let Some(uniform_color) = uniform_as_color(program, name.as_str()) {
            color = mul_color(color, uniform_color);
        }
    }
    if let Some(name) = &program.semantics.alpha_uniform {
        if let Some(uniform_color) = uniform_as_color(program, name.as_str()) {
            color[3] *= uniform_color[0];
        }
    }
    color.map(|component| component.clamp(0.0, 1.0))
}

fn sample_texture(texture: &TextureObject, uv: [f32; 2]) -> [f32; 4] {
    let level = choose_texture_level(texture);
    sample_texture_level(
        level.width,
        level.height,
        level.data.as_slice(),
        uv,
        texture.min_filter.max(texture.mag_filter),
        texture.wrap_s,
        texture.wrap_t,
    )
}

fn choose_texture_level(texture: &TextureObject) -> TextureLevel {
    texture.mipmaps.first().cloned().unwrap_or(TextureLevel {
        width: texture.width,
        height: texture.height,
        data: texture.data.clone(),
    })
}

fn sample_texture_level(
    width: u32,
    height: u32,
    data: &[u8],
    uv: [f32; 2],
    filter: u32,
    wrap_s: u32,
    wrap_t: u32,
) -> [f32; 4] {
    let u = wrap_coord(uv[0], wrap_s);
    let v = wrap_coord(uv[1], wrap_t);
    if filter == LINEAR || filter == LINEAR_MIPMAP_LINEAR || filter == LINEAR_MIPMAP_NEAREST {
        let x = u * (width as f32 - 1.0);
        let y = (1.0 - v) * (height as f32 - 1.0);
        let x0 = x.floor().clamp(0.0, width as f32 - 1.0) as usize;
        let x1 = (x0 + 1).min(width as usize - 1);
        let y0 = y.floor().clamp(0.0, height as f32 - 1.0) as usize;
        let y1 = (y0 + 1).min(height as usize - 1);
        let tx = x.fract();
        let ty = y.fract();
        let c00 = texel(width, data, x0, y0);
        let c10 = texel(width, data, x1, y0);
        let c01 = texel(width, data, x0, y1);
        let c11 = texel(width, data, x1, y1);
        let top = lerp_color(c00, c10, tx);
        let bottom = lerp_color(c01, c11, tx);
        lerp_color(top, bottom, ty)
    } else {
        let x = (u * (width as f32 - 1.0))
            .round()
            .clamp(0.0, width as f32 - 1.0) as usize;
        let y = ((1.0 - v) * (height as f32 - 1.0))
            .round()
            .clamp(0.0, height as f32 - 1.0) as usize;
        texel(width, data, x, y)
    }
}

fn wrap_coord(mut value: f32, mode: u32) -> f32 {
    match mode {
        REPEAT => value.rem_euclid(1.0),
        MIRRORED_REPEAT => {
            let mirrored = value.rem_euclid(2.0);
            if mirrored > 1.0 {
                2.0 - mirrored
            } else {
                mirrored
            }
        }
        _ => {
            value = value.clamp(0.0, 1.0);
            value
        }
    }
}

fn texel(width: u32, data: &[u8], x: usize, y: usize) -> [f32; 4] {
    let offset = (y * width as usize + x) * 4;
    [
        data.get(offset).copied().unwrap_or(255) as f32 / 255.0,
        data.get(offset + 1).copied().unwrap_or(255) as f32 / 255.0,
        data.get(offset + 2).copied().unwrap_or(255) as f32 / 255.0,
        data.get(offset + 3).copied().unwrap_or(255) as f32 / 255.0,
    ]
}

fn lerp_color(a: [f32; 4], b: [f32; 4], t: f32) -> [f32; 4] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        a[3] + (b[3] - a[3]) * t,
    ]
}

fn mul_color(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    [a[0] * b[0], a[1] * b[1], a[2] * b[2], a[3] * b[3]]
}

fn blend_colors(
    src: [f32; 4],
    dst: [f32; 4],
    src_rgb_factor: u32,
    dst_rgb_factor: u32,
    src_alpha_factor: u32,
    dst_alpha_factor: u32,
    equation_rgb: u32,
    equation_alpha: u32,
) -> [f32; 4] {
    let src_rgb = factor_color(src_rgb_factor, src, dst);
    let dst_rgb = factor_color(dst_rgb_factor, src, dst);
    let src_alpha = factor_color(src_alpha_factor, src, dst)[3];
    let dst_alpha = factor_color(dst_alpha_factor, src, dst)[3];
    let rgb = apply_equation(
        [
            src[0] * src_rgb[0],
            src[1] * src_rgb[1],
            src[2] * src_rgb[2],
        ],
        [
            dst[0] * dst_rgb[0],
            dst[1] * dst_rgb[1],
            dst[2] * dst_rgb[2],
        ],
        equation_rgb,
    );
    let alpha = apply_scalar_equation(src[3] * src_alpha, dst[3] * dst_alpha, equation_alpha);
    [rgb[0], rgb[1], rgb[2], alpha]
}

fn factor_color(factor: u32, src: [f32; 4], dst: [f32; 4]) -> [f32; 4] {
    let alpha = src[3];
    match factor {
        ZERO => [0.0, 0.0, 0.0, 0.0],
        ONE => [1.0, 1.0, 1.0, 1.0],
        SRC_COLOR => [src[0], src[1], src[2], src[3]],
        ONE_MINUS_SRC_COLOR => [1.0 - src[0], 1.0 - src[1], 1.0 - src[2], 1.0 - src[3]],
        DST_COLOR => [dst[0], dst[1], dst[2], dst[3]],
        ONE_MINUS_DST_COLOR => [1.0 - dst[0], 1.0 - dst[1], 1.0 - dst[2], 1.0 - dst[3]],
        SRC_ALPHA => [alpha, alpha, alpha, alpha],
        ONE_MINUS_SRC_ALPHA => [1.0 - alpha, 1.0 - alpha, 1.0 - alpha, 1.0 - alpha],
        DST_ALPHA => [dst[3], dst[3], dst[3], dst[3]],
        ONE_MINUS_DST_ALPHA => [1.0 - dst[3], 1.0 - dst[3], 1.0 - dst[3], 1.0 - dst[3]],
        SRC_ALPHA_SATURATE => {
            let factor = src[3].min(1.0 - dst[3]);
            [factor, factor, factor, 1.0]
        }
        _ => [1.0, 1.0, 1.0, 1.0],
    }
}

fn apply_equation(src: [f32; 3], dst: [f32; 3], equation: u32) -> [f32; 3] {
    match equation {
        FUNC_SUBTRACT => [src[0] - dst[0], src[1] - dst[1], src[2] - dst[2]],
        FUNC_REVERSE_SUBTRACT => [dst[0] - src[0], dst[1] - src[1], dst[2] - src[2]],
        _ => [src[0] + dst[0], src[1] + dst[1], src[2] + dst[2]],
    }
}

fn apply_scalar_equation(src: f32, dst: f32, equation: u32) -> f32 {
    match equation {
        FUNC_SUBTRACT => src - dst,
        FUNC_REVERSE_SUBTRACT => dst - src,
        _ => src + dst,
    }
}

fn mul_mat4_vec4(matrix: [f32; 16], vector: [f32; 4]) -> [f32; 4] {
    [
        matrix[0] * vector[0]
            + matrix[4] * vector[1]
            + matrix[8] * vector[2]
            + matrix[12] * vector[3],
        matrix[1] * vector[0]
            + matrix[5] * vector[1]
            + matrix[9] * vector[2]
            + matrix[13] * vector[3],
        matrix[2] * vector[0]
            + matrix[6] * vector[1]
            + matrix[10] * vector[2]
            + matrix[14] * vector[3],
        matrix[3] * vector[0]
            + matrix[7] * vector[1]
            + matrix[11] * vector[2]
            + matrix[15] * vector[3],
    ]
}

fn execute_vertex_shader(
    executable: &ProgramExecutable,
    program: &ProgramObject,
    vertex_index: usize,
    vao: &VertexArrayObject,
    buffers: &HashMap<u32, BufferObject>,
) -> Option<VertexOutputs> {
    let entry = executable
        .vertex
        .module
        .entry_points
        .get(executable.vertex.entry_point_index)?;
    let mut globals = build_shader_globals(&executable.vertex.module, program);
    let empty_textures = HashMap::new();
    let empty_units: [TextureUnitState; 0] = [];
    let arguments = entry
        .function
        .arguments
        .iter()
        .map(|arg| {
            build_vertex_argument_value(
                arg,
                &executable.vertex.module,
                program,
                vertex_index,
                vao,
                buffers,
            )
        })
        .collect::<Vec<_>>();
    let mut executor = ShaderExecutor::new(
        &executable.vertex.module,
        &executable.vertex.module.functions,
        &entry.function,
        &mut globals,
        &empty_textures,
        empty_units.as_slice(),
        arguments,
    );
    let returned = executor.execute()?;
    let mut output = ShaderStageOutput::default();
    if let Some(result) = &entry.function.result {
        collect_stage_output(
            &executable.vertex.module,
            returned,
            result.ty,
            result.binding.as_ref(),
            &mut output,
        );
    } else {
        return None;
    }

    Some(VertexOutputs {
        clip_position: output.clip_position.unwrap_or([0.0, 0.0, 0.0, 1.0]),
        point_size: output.point_size.unwrap_or(1.0),
        varyings_by_location: output.varyings_by_location,
        varyings_by_name: output.varyings_by_name,
    })
}

fn execute_fragment_shader(
    executable: &ProgramExecutable,
    program: &ProgramObject,
    textures: &HashMap<u32, TextureObject>,
    texture_units: &[TextureUnitState],
    input: FragmentInputState,
) -> Option<[f32; 4]> {
    let entry = executable
        .fragment
        .module
        .entry_points
        .get(executable.fragment.entry_point_index)?;
    let mut globals = build_shader_globals(&executable.fragment.module, program);
    let arguments = entry
        .function
        .arguments
        .iter()
        .map(|arg| build_fragment_argument_value(arg, &executable.fragment.module, &input))
        .collect::<Vec<_>>();
    let mut executor = ShaderExecutor::new(
        &executable.fragment.module,
        &executable.fragment.module.functions,
        &entry.function,
        &mut globals,
        textures,
        texture_units,
        arguments,
    );
    let returned = executor.execute()?;
    let mut output = ShaderStageOutput::default();
    if let Some(result) = &entry.function.result {
        collect_stage_output(
            &executable.fragment.module,
            returned,
            result.ty,
            result.binding.as_ref(),
            &mut output,
        );
    }
    output.fragment_color
}

fn build_shader_globals(
    module: &NagaModule,
    program: &ProgramObject,
) -> HashMap<NagaHandle<NagaGlobalVariable>, ShaderValue> {
    let mut globals = HashMap::new();
    for (handle, global) in module.global_variables.iter() {
        let value = if let Some(name) = &global.name {
            if let Some(uniform_value) = program.uniform_values.get(name) {
                uniform_to_shader_value(uniform_value, module, global.ty)
            } else {
                default_global_value(module, global, program, name.as_str())
            }
        } else {
            zero_value_for_type(module, global.ty)
        };
        globals.insert(handle, value);
    }
    globals
}

fn default_global_value(
    module: &NagaModule,
    global: &NagaGlobalVariable,
    program: &ProgramObject,
    name: &str,
) -> ShaderValue {
    match &module.types[global.ty].inner {
        NagaTypeInner::Image { .. } | NagaTypeInner::Sampler { .. } => {
            let unit = uniform_as_texture_unit(program, name).unwrap_or(0);
            ShaderValue::Sampler2D(unit)
        }
        _ => {
            if let Some(init) = global.init {
                eval_global_expression(module, init)
                    .unwrap_or_else(|| zero_value_for_type(module, global.ty))
            } else {
                zero_value_for_type(module, global.ty)
            }
        }
    }
}

fn uniform_to_shader_value(
    uniform: &UniformValue,
    module: &NagaModule,
    ty: NagaHandle<NagaType>,
) -> ShaderValue {
    match &module.types[ty].inner {
        NagaTypeInner::Scalar(scalar) => match scalar.kind {
            NagaScalarKind::Float => ShaderValue::Scalar(ShaderScalar::Float(
                uniform_value_f32(uniform, 0).unwrap_or(0.0),
            )),
            NagaScalarKind::Sint => ShaderValue::Scalar(ShaderScalar::Int(
                uniform_value_i32(uniform, 0).unwrap_or(0),
            )),
            NagaScalarKind::Uint => ShaderValue::Scalar(ShaderScalar::UInt(
                uniform_value_i32(uniform, 0).unwrap_or(0).max(0) as u32,
            )),
            NagaScalarKind::Bool => ShaderValue::Scalar(ShaderScalar::Bool(
                uniform_value_i32(uniform, 0).unwrap_or(0) != 0,
            )),
            _ => ShaderValue::Void,
        },
        NagaTypeInner::Vector { size, scalar } => {
            let count = *size as usize;
            let mut lanes = Vec::with_capacity(count);
            for index in 0..count {
                let lane = match scalar.kind {
                    NagaScalarKind::Float => {
                        ShaderScalar::Float(uniform_value_f32(uniform, index).unwrap_or(0.0))
                    }
                    NagaScalarKind::Sint => {
                        ShaderScalar::Int(uniform_value_i32(uniform, index).unwrap_or(0))
                    }
                    NagaScalarKind::Uint => ShaderScalar::UInt(
                        uniform_value_i32(uniform, index).unwrap_or(0).max(0) as u32,
                    ),
                    NagaScalarKind::Bool => {
                        ShaderScalar::Bool(uniform_value_i32(uniform, index).unwrap_or(0) != 0)
                    }
                    _ => ShaderScalar::Float(0.0),
                };
                lanes.push(lane);
            }
            ShaderValue::Vector(lanes)
        }
        NagaTypeInner::Matrix { columns, rows, .. } => {
            let count = (*columns as usize) * (*rows as usize);
            let mut data = Vec::with_capacity(count);
            for index in 0..count {
                data.push(uniform_value_f32(uniform, index).unwrap_or(0.0));
            }
            ShaderValue::Matrix {
                columns: *columns as usize,
                rows: *rows as usize,
                data,
            }
        }
        NagaTypeInner::Image { .. } | NagaTypeInner::Sampler { .. } => {
            let unit = uniform_value_i32(uniform, 0).unwrap_or(0).max(0) as usize;
            ShaderValue::Sampler2D(unit)
        }
        _ => zero_value_for_type(module, ty),
    }
}

fn uniform_value_f32(uniform: &UniformValue, index: usize) -> Option<f32> {
    match uniform {
        UniformValue::Float(values) => values
            .get(index)
            .copied()
            .or_else(|| values.last().copied()),
        UniformValue::Int(values) => values
            .get(index)
            .copied()
            .map(|value| value as f32)
            .or_else(|| values.last().copied().map(|value| value as f32)),
    }
}

fn uniform_value_i32(uniform: &UniformValue, index: usize) -> Option<i32> {
    match uniform {
        UniformValue::Float(values) => values
            .get(index)
            .copied()
            .map(|value| value as i32)
            .or_else(|| values.last().copied().map(|value| value as i32)),
        UniformValue::Int(values) => values
            .get(index)
            .copied()
            .or_else(|| values.last().copied()),
    }
}

fn build_vertex_argument_value(
    arg: &NagaFunctionArgument,
    module: &NagaModule,
    program: &ProgramObject,
    vertex_index: usize,
    vao: &VertexArrayObject,
    buffers: &HashMap<u32, BufferObject>,
) -> ShaderValue {
    if arg.binding.is_none() {
        if let NagaTypeInner::Struct { members, .. } = &module.types[arg.ty].inner {
            return ShaderValue::Struct(
                members
                    .iter()
                    .map(|member| {
                        build_vertex_struct_member_value(
                            member,
                            module,
                            program,
                            vertex_index,
                            vao,
                            buffers,
                        )
                    })
                    .collect::<Vec<_>>(),
            );
        }
    }
    if let Some(binding) = &arg.binding {
        match binding {
            NagaBinding::Location { location, .. } => {
                let value = fetch_attribute(*location, vertex_index, vao, buffers);
                return attribute_value_for_type(module, arg.ty, value);
            }
            NagaBinding::BuiltIn(NagaBuiltIn::VertexIndex) => {
                return ShaderValue::Scalar(ShaderScalar::UInt(vertex_index as u32));
            }
            NagaBinding::BuiltIn(NagaBuiltIn::InstanceIndex) => {
                return ShaderValue::Scalar(ShaderScalar::UInt(0));
            }
            _ => {}
        }
    }
    if let Some(name) = &arg.name {
        if let Some(location) = program.attribute_locations.get(name) {
            let value = fetch_attribute(*location as u32, vertex_index, vao, buffers);
            return attribute_value_for_type(module, arg.ty, value);
        }
    }
    zero_value_for_type(module, arg.ty)
}

fn build_vertex_struct_member_value(
    member: &naga::StructMember,
    module: &NagaModule,
    program: &ProgramObject,
    vertex_index: usize,
    vao: &VertexArrayObject,
    buffers: &HashMap<u32, BufferObject>,
) -> ShaderValue {
    if let Some(binding) = &member.binding {
        match binding {
            NagaBinding::Location { location, .. } => {
                let value = fetch_attribute(*location, vertex_index, vao, buffers);
                return attribute_value_for_type(module, member.ty, value);
            }
            NagaBinding::BuiltIn(NagaBuiltIn::VertexIndex) => {
                return ShaderValue::Scalar(ShaderScalar::UInt(vertex_index as u32));
            }
            _ => {}
        }
    }
    if let Some(name) = &member.name {
        if let Some(location) = program.attribute_locations.get(name) {
            let value = fetch_attribute(*location as u32, vertex_index, vao, buffers);
            return attribute_value_for_type(module, member.ty, value);
        }
    }
    zero_value_for_type(module, member.ty)
}

fn build_fragment_argument_value(
    arg: &NagaFunctionArgument,
    module: &NagaModule,
    input: &FragmentInputState,
) -> ShaderValue {
    if arg.binding.is_none() {
        if let NagaTypeInner::Struct { members, .. } = &module.types[arg.ty].inner {
            return ShaderValue::Struct(
                members
                    .iter()
                    .map(|member| build_fragment_struct_member_value(member, module, input))
                    .collect::<Vec<_>>(),
            );
        }
    }
    if let Some(binding) = &arg.binding {
        match binding {
            NagaBinding::Location { location, .. } => {
                if let Some(value) = input.varyings_by_location.get(location) {
                    return coerce_value_to_type(module, value.clone(), arg.ty);
                }
            }
            NagaBinding::BuiltIn(NagaBuiltIn::Position { .. }) => {
                return ShaderValue::Vector(
                    input
                        .frag_coord
                        .into_iter()
                        .map(ShaderScalar::Float)
                        .collect::<Vec<_>>(),
                );
            }
            NagaBinding::BuiltIn(NagaBuiltIn::FrontFacing) => {
                return ShaderValue::Scalar(ShaderScalar::Bool(input.front_facing));
            }
            NagaBinding::BuiltIn(NagaBuiltIn::PointCoord) => {
                return ShaderValue::Vector(
                    input
                        .point_coord
                        .into_iter()
                        .map(ShaderScalar::Float)
                        .collect::<Vec<_>>(),
                );
            }
            _ => {}
        }
    }
    if let Some(name) = &arg.name {
        if let Some(value) = input.varyings_by_name.get(name) {
            return coerce_value_to_type(module, value.clone(), arg.ty);
        }
    }
    zero_value_for_type(module, arg.ty)
}

fn build_fragment_struct_member_value(
    member: &naga::StructMember,
    module: &NagaModule,
    input: &FragmentInputState,
) -> ShaderValue {
    if let Some(binding) = &member.binding {
        match binding {
            NagaBinding::Location { location, .. } => {
                if let Some(value) = input.varyings_by_location.get(location) {
                    return coerce_value_to_type(module, value.clone(), member.ty);
                }
            }
            NagaBinding::BuiltIn(NagaBuiltIn::Position { .. }) => {
                return ShaderValue::Vector(
                    input
                        .frag_coord
                        .into_iter()
                        .map(ShaderScalar::Float)
                        .collect::<Vec<_>>(),
                );
            }
            NagaBinding::BuiltIn(NagaBuiltIn::FrontFacing) => {
                return ShaderValue::Scalar(ShaderScalar::Bool(input.front_facing));
            }
            NagaBinding::BuiltIn(NagaBuiltIn::PointCoord) => {
                return ShaderValue::Vector(
                    input
                        .point_coord
                        .into_iter()
                        .map(ShaderScalar::Float)
                        .collect::<Vec<_>>(),
                );
            }
            _ => {}
        }
    }
    if let Some(name) = &member.name {
        if let Some(value) = input.varyings_by_name.get(name) {
            return coerce_value_to_type(module, value.clone(), member.ty);
        }
    }
    zero_value_for_type(module, member.ty)
}

fn build_fragment_input_state(
    executable: &ShaderExecutable,
    triangle: &[VertexOutputs; 3],
    bary: [f32; 3],
    inv_ws: [f32; 3],
    inv_w_sum: f32,
    frag_coord: [f32; 4],
    front_facing: bool,
) -> FragmentInputState {
    let mut input = FragmentInputState {
        frag_coord,
        point_coord: [0.5, 0.5],
        front_facing,
        ..FragmentInputState::default()
    };

    let entry = match executable
        .module
        .entry_points
        .get(executable.entry_point_index)
    {
        Some(entry) => entry,
        None => return input,
    };

    for arg in &entry.function.arguments {
        if let Some(NagaBinding::Location { location, .. }) = &arg.binding {
            if let (Some(v0), Some(v1), Some(v2)) = (
                triangle[0].varyings_by_location.get(location),
                triangle[1].varyings_by_location.get(location),
                triangle[2].varyings_by_location.get(location),
            ) {
                input.varyings_by_location.insert(
                    *location,
                    interpolate_shader_value(v0, v1, v2, bary, inv_ws, inv_w_sum),
                );
            }
        }
        if let Some(name) = &arg.name {
            if let (Some(v0), Some(v1), Some(v2)) = (
                triangle[0].varyings_by_name.get(name),
                triangle[1].varyings_by_name.get(name),
                triangle[2].varyings_by_name.get(name),
            ) {
                input.varyings_by_name.insert(
                    name.clone(),
                    interpolate_shader_value(v0, v1, v2, bary, inv_ws, inv_w_sum),
                );
            }
        }
    }

    input
}

fn collect_stage_output(
    module: &NagaModule,
    value: ShaderValue,
    ty: NagaHandle<NagaType>,
    binding: Option<&NagaBinding>,
    output: &mut ShaderStageOutput,
) {
    if let Some(binding) = binding {
        assign_bound_output(binding, value, output);
        return;
    }
    if let NagaTypeInner::Struct { members, .. } = &module.types[ty].inner {
        if let ShaderValue::Struct(fields) = value {
            for (index, member) in members.iter().enumerate() {
                if let Some(field_value) = fields.get(index).cloned() {
                    collect_stage_output(
                        module,
                        field_value,
                        member.ty,
                        member.binding.as_ref(),
                        output,
                    );
                }
            }
        }
    }
}

fn assign_bound_output(binding: &NagaBinding, value: ShaderValue, output: &mut ShaderStageOutput) {
    match binding {
        NagaBinding::BuiltIn(NagaBuiltIn::Position { .. }) => {
            if let Some(vec4) = shader_value_to_vec4(value) {
                output.clip_position = Some(vec4);
            }
        }
        NagaBinding::BuiltIn(NagaBuiltIn::PointSize) => {
            output.point_size = shader_value_to_f32(&value);
        }
        NagaBinding::Location { location, .. } => {
            output.varyings_by_location.insert(*location, value.clone());
            if *location == 0 {
                if let Some(color) = shader_value_to_vec4(value.clone()) {
                    output.fragment_color = Some(color);
                }
            }
        }
        _ => {}
    }
}

impl<'a> ShaderExecutor<'a> {
    fn new(
        module: &'a NagaModule,
        functions: &'a naga::Arena<NagaFunction>,
        function: &'a NagaFunction,
        globals: &'a mut HashMap<NagaHandle<NagaGlobalVariable>, ShaderValue>,
        textures: &'a HashMap<u32, TextureObject>,
        texture_units: &'a [TextureUnitState],
        arguments: Vec<ShaderValue>,
    ) -> Self {
        let mut locals = HashMap::new();
        for (handle, local) in function.local_variables.iter() {
            let value = local
                .init
                .and_then(|init| eval_global_expression(module, init))
                .unwrap_or_else(|| zero_value_for_type(module, local.ty));
            locals.insert(handle, value);
        }
        Self {
            module,
            functions,
            function,
            globals,
            textures,
            texture_units,
            arguments,
            locals,
            call_results: HashMap::new(),
            typifier: NagaTypifier::new(),
        }
    }

    fn execute(&mut self) -> Option<ShaderValue> {
        let (_, returned) = self.execute_block(&self.function.body);
        returned
    }

    fn execute_block(&mut self, block: &naga::Block) -> (FlowControl, Option<ShaderValue>) {
        for statement in block {
            let (flow, returned) = self.execute_statement(statement);
            if !matches!(flow, FlowControl::None) {
                return (flow, returned);
            }
        }
        (FlowControl::None, None)
    }

    fn execute_statement(
        &mut self,
        statement: &NagaStatement,
    ) -> (FlowControl, Option<ShaderValue>) {
        match statement {
            NagaStatement::Emit(_) | NagaStatement::Barrier(_) => (FlowControl::None, None),
            NagaStatement::Block(block) => self.execute_block(block),
            NagaStatement::If {
                condition,
                accept,
                reject,
            } => {
                if self
                    .eval_expr(*condition)
                    .as_ref()
                    .and_then(shader_value_to_bool_ref)
                    .unwrap_or(false)
                {
                    self.execute_block(accept)
                } else {
                    self.execute_block(reject)
                }
            }
            NagaStatement::Loop {
                body,
                continuing,
                break_if,
            } => loop {
                let (body_flow, returned) = self.execute_block(body);
                match body_flow {
                    FlowControl::None => {}
                    FlowControl::Break => return (FlowControl::None, None),
                    FlowControl::Continue => {}
                    FlowControl::Return | FlowControl::Kill => return (body_flow, returned),
                }
                let (continuing_flow, returned) = self.execute_block(continuing);
                match continuing_flow {
                    FlowControl::None => {}
                    FlowControl::Break => return (FlowControl::None, None),
                    FlowControl::Continue => {}
                    FlowControl::Return | FlowControl::Kill => return (continuing_flow, returned),
                }
                if let Some(break_if) = break_if {
                    if self
                        .eval_expr(*break_if)
                        .as_ref()
                        .and_then(shader_value_to_bool_ref)
                        .unwrap_or(false)
                    {
                        return (FlowControl::None, None);
                    }
                }
            },
            NagaStatement::Break => (FlowControl::Break, None),
            NagaStatement::Continue => (FlowControl::Continue, None),
            NagaStatement::Return { value } => (
                FlowControl::Return,
                value.and_then(|handle| self.eval_expr(handle)),
            ),
            NagaStatement::Kill => (FlowControl::Kill, None),
            NagaStatement::Store { pointer, value } => {
                if let (Some(pointer_value), Some(stored_value)) =
                    (self.eval_expr(*pointer), self.eval_expr(*value))
                {
                    let _ = self.store_pointer(pointer_value, stored_value);
                }
                (FlowControl::None, None)
            }
            NagaStatement::Call {
                function,
                arguments,
                result,
            } => {
                let callee = &self.functions[*function];
                let evaluated_args = arguments
                    .iter()
                    .filter_map(|arg| self.eval_expr(*arg))
                    .collect::<Vec<_>>();
                let mut child = ShaderExecutor::new(
                    self.module,
                    self.functions,
                    callee,
                    self.globals,
                    self.textures,
                    self.texture_units,
                    evaluated_args,
                );
                let returned = child.execute().unwrap_or(ShaderValue::Void);
                if let Some(result) = result {
                    self.call_results.insert(*result, returned);
                }
                (FlowControl::None, None)
            }
            _ => (FlowControl::None, None),
        }
    }

    fn eval_expr(&mut self, handle: NagaHandle<NagaExpression>) -> Option<ShaderValue> {
        let ctx = NagaResolveContext::with_locals(
            self.module,
            &self.function.local_variables,
            &self.function.arguments,
        );
        let _ = self
            .typifier
            .grow(handle, &self.function.expressions, &ctx)
            .ok();
        match &self.function.expressions[handle] {
            NagaExpression::Literal(literal) => Some(shader_value_from_literal(literal)),
            NagaExpression::Constant(constant) => {
                eval_global_expression(self.module, self.module.constants[*constant].init)
            }
            NagaExpression::Override(override_handle) => self.module.overrides[*override_handle]
                .init
                .and_then(|init| eval_global_expression(self.module, init)),
            NagaExpression::ZeroValue(ty) => Some(zero_value_for_type(self.module, *ty)),
            NagaExpression::Compose { ty, components } => {
                let values = components
                    .iter()
                    .filter_map(|component| self.eval_expr(*component))
                    .collect::<Vec<_>>();
                compose_value(self.module, *ty, values)
            }
            NagaExpression::Access { base, index } => {
                let base_value = self.eval_expr(*base)?;
                let index_value = self.eval_expr(*index)?;
                Some(access_value(
                    base_value,
                    shader_value_to_index(&index_value)?,
                ))
            }
            NagaExpression::AccessIndex { base, index } => {
                let base_value = self.eval_expr(*base)?;
                Some(access_value(base_value, *index as usize))
            }
            NagaExpression::Splat { size, value } => {
                let lane = self.eval_expr(*value)?;
                let scalar = shader_value_to_scalar(&lane)?;
                Some(ShaderValue::Vector(vec![scalar; *size as usize]))
            }
            NagaExpression::Swizzle {
                size,
                vector,
                pattern,
            } => {
                let value = self.eval_expr(*vector)?;
                swizzle_value(value, *size as usize, pattern)
            }
            NagaExpression::FunctionArgument(index) => self.arguments.get(*index as usize).cloned(),
            NagaExpression::GlobalVariable(handle) => {
                match self.module.global_variables[*handle].space {
                    NagaAddressSpace::Handle => self.globals.get(handle).cloned(),
                    _ => Some(ShaderValue::Pointer(ShaderPointer::Global(*handle))),
                }
            }
            NagaExpression::LocalVariable(handle) => {
                Some(ShaderValue::Pointer(ShaderPointer::Local(*handle)))
            }
            NagaExpression::Load { pointer } => {
                let pointer_value = self.eval_expr(*pointer)?;
                self.load_pointer(pointer_value)
            }
            NagaExpression::ImageSample {
                image,
                sampler,
                coordinate,
                ..
            } => {
                let image_value = self.eval_expr(*image)?;
                let sampler_value = self.eval_expr(*sampler)?;
                let coordinate_value = self.eval_expr(*coordinate)?;
                let uv = shader_value_to_vec_f32(&coordinate_value, 2)?;
                let unit = shader_value_to_sampler_unit(&image_value)
                    .or_else(|| shader_value_to_sampler_unit(&sampler_value))
                    .unwrap_or(0);
                let texture_id = self
                    .texture_units
                    .get(unit)
                    .map(|entry| entry.bound_2d)
                    .unwrap_or(0);
                let sampled = self
                    .textures
                    .get(&texture_id)
                    .map(|texture| sample_texture(texture, [uv[0], uv[1]]))
                    .unwrap_or([1.0, 1.0, 1.0, 1.0]);
                Some(ShaderValue::Vector(
                    sampled
                        .into_iter()
                        .map(ShaderScalar::Float)
                        .collect::<Vec<_>>(),
                ))
            }
            NagaExpression::Unary { op, expr } => {
                let value = self.eval_expr(*expr)?;
                apply_unary(*op, value)
            }
            NagaExpression::Binary { op, left, right } => {
                let left = self.eval_expr(*left)?;
                let right = self.eval_expr(*right)?;
                apply_binary(self.module, *op, left, right)
            }
            NagaExpression::Select {
                condition,
                accept,
                reject,
            } => {
                if self
                    .eval_expr(*condition)
                    .as_ref()
                    .and_then(shader_value_to_bool_ref)
                    .unwrap_or(false)
                {
                    self.eval_expr(*accept)
                } else {
                    self.eval_expr(*reject)
                }
            }
            NagaExpression::Relational { fun, argument } => {
                let argument = self.eval_expr(*argument)?;
                apply_relational(*fun, argument)
            }
            NagaExpression::Math {
                fun,
                arg,
                arg1,
                arg2,
                arg3,
            } => {
                let arg = self.eval_expr(*arg)?;
                let arg1 = arg1.and_then(|handle| self.eval_expr(handle));
                let arg2 = arg2.and_then(|handle| self.eval_expr(handle));
                let arg3 = arg3.and_then(|handle| self.eval_expr(handle));
                apply_math(*fun, arg, arg1, arg2, arg3)
            }
            NagaExpression::As { expr, kind, .. } => {
                let value = self.eval_expr(*expr)?;
                Some(cast_shader_value(value, *kind))
            }
            NagaExpression::CallResult(_) => self.call_results.get(&handle).cloned(),
            _ => None,
        }
    }

    fn load_pointer(&self, value: ShaderValue) -> Option<ShaderValue> {
        match value {
            ShaderValue::Pointer(pointer) => self.read_pointer(&pointer),
            other => Some(other),
        }
    }

    fn read_pointer(&self, pointer: &ShaderPointer) -> Option<ShaderValue> {
        match pointer {
            ShaderPointer::Global(handle) => self.globals.get(handle).cloned(),
            ShaderPointer::Local(handle) => self.locals.get(handle).cloned(),
            ShaderPointer::Argument(index) => self.arguments.get(*index as usize).cloned(),
            ShaderPointer::Access { base, index } => {
                let value = self.read_pointer(base)?;
                Some(access_value(value, *index))
            }
        }
    }

    fn store_pointer(&mut self, pointer: ShaderValue, value: ShaderValue) -> Option<()> {
        let pointer = match pointer {
            ShaderValue::Pointer(pointer) => pointer,
            _ => return None,
        };
        self.write_pointer(&pointer, value)
    }

    fn write_pointer(&mut self, pointer: &ShaderPointer, value: ShaderValue) -> Option<()> {
        match pointer {
            ShaderPointer::Global(handle) => {
                self.globals.insert(*handle, value);
                Some(())
            }
            ShaderPointer::Local(handle) => {
                self.locals.insert(*handle, value);
                Some(())
            }
            ShaderPointer::Argument(index) => {
                if let Some(slot) = self.arguments.get_mut(*index as usize) {
                    *slot = value;
                    Some(())
                } else {
                    None
                }
            }
            ShaderPointer::Access { base, index } => {
                let mut base_value = self.read_pointer(base)?;
                set_access_value(&mut base_value, *index, value)?;
                self.write_pointer(base, base_value)
            }
        }
    }
}

fn shader_value_from_literal(literal: &NagaLiteral) -> ShaderValue {
    match literal {
        NagaLiteral::F32(value) => ShaderValue::Scalar(ShaderScalar::Float(*value)),
        NagaLiteral::I32(value) => ShaderValue::Scalar(ShaderScalar::Int(*value)),
        NagaLiteral::U32(value) => ShaderValue::Scalar(ShaderScalar::UInt(*value)),
        NagaLiteral::Bool(value) => ShaderValue::Scalar(ShaderScalar::Bool(*value)),
        _ => ShaderValue::Void,
    }
}

fn eval_global_expression(
    module: &NagaModule,
    handle: NagaHandle<NagaExpression>,
) -> Option<ShaderValue> {
    match &module.global_expressions[handle] {
        NagaExpression::Literal(literal) => Some(shader_value_from_literal(literal)),
        NagaExpression::Constant(constant) => {
            eval_global_expression(module, module.constants[*constant].init)
        }
        NagaExpression::Override(override_handle) => module.overrides[*override_handle]
            .init
            .and_then(|init| eval_global_expression(module, init)),
        NagaExpression::ZeroValue(ty) => Some(zero_value_for_type(module, *ty)),
        NagaExpression::Compose { ty, components } => {
            let values = components
                .iter()
                .filter_map(|component| eval_global_expression(module, *component))
                .collect::<Vec<_>>();
            compose_value(module, *ty, values)
        }
        _ => None,
    }
}

fn zero_value_for_type(module: &NagaModule, ty: NagaHandle<NagaType>) -> ShaderValue {
    match &module.types[ty].inner {
        NagaTypeInner::Scalar(scalar) => ShaderValue::Scalar(match scalar.kind {
            NagaScalarKind::Float => ShaderScalar::Float(0.0),
            NagaScalarKind::Sint => ShaderScalar::Int(0),
            NagaScalarKind::Uint => ShaderScalar::UInt(0),
            NagaScalarKind::Bool => ShaderScalar::Bool(false),
            _ => ShaderScalar::Float(0.0),
        }),
        NagaTypeInner::Vector { size, scalar } => ShaderValue::Vector(
            (0..(*size as usize))
                .map(|_| match scalar.kind {
                    NagaScalarKind::Float => ShaderScalar::Float(0.0),
                    NagaScalarKind::Sint => ShaderScalar::Int(0),
                    NagaScalarKind::Uint => ShaderScalar::UInt(0),
                    NagaScalarKind::Bool => ShaderScalar::Bool(false),
                    _ => ShaderScalar::Float(0.0),
                })
                .collect::<Vec<_>>(),
        ),
        NagaTypeInner::Matrix { columns, rows, .. } => ShaderValue::Matrix {
            columns: *columns as usize,
            rows: *rows as usize,
            data: vec![0.0; (*columns as usize) * (*rows as usize)],
        },
        NagaTypeInner::Struct { members, .. } => ShaderValue::Struct(
            members
                .iter()
                .map(|member| zero_value_for_type(module, member.ty))
                .collect::<Vec<_>>(),
        ),
        NagaTypeInner::Array { base, size, .. } => {
            let len = match size {
                naga::ArraySize::Constant(value) => value.get() as usize,
                _ => 0,
            };
            ShaderValue::Array(
                (0..len)
                    .map(|_| zero_value_for_type(module, *base))
                    .collect::<Vec<_>>(),
            )
        }
        NagaTypeInner::Image { .. } | NagaTypeInner::Sampler { .. } => ShaderValue::Sampler2D(0),
        _ => ShaderValue::Void,
    }
}

fn compose_value(
    module: &NagaModule,
    ty: NagaHandle<NagaType>,
    components: Vec<ShaderValue>,
) -> Option<ShaderValue> {
    match &module.types[ty].inner {
        NagaTypeInner::Scalar(_) => components.into_iter().next(),
        NagaTypeInner::Vector { size, scalar } => {
            let mut lanes = Vec::new();
            for component in components {
                match component {
                    ShaderValue::Scalar(lane) => lanes.push(cast_scalar(lane, scalar.kind)),
                    ShaderValue::Vector(values) => lanes.extend(
                        values
                            .into_iter()
                            .map(|lane| cast_scalar(lane, scalar.kind)),
                    ),
                    _ => {}
                }
            }
            lanes.resize(*size as usize, default_scalar_for_kind(scalar.kind));
            Some(ShaderValue::Vector(lanes))
        }
        NagaTypeInner::Matrix { columns, rows, .. } => {
            let mut data = Vec::new();
            for component in components {
                match component {
                    ShaderValue::Scalar(ShaderScalar::Float(value)) => data.push(value),
                    ShaderValue::Vector(values) => {
                        for value in values {
                            data.push(shader_scalar_to_f32(&value).unwrap_or(0.0));
                        }
                    }
                    ShaderValue::Matrix { data: values, .. } => data.extend(values),
                    _ => {}
                }
            }
            data.resize((*columns as usize) * (*rows as usize), 0.0);
            Some(ShaderValue::Matrix {
                columns: *columns as usize,
                rows: *rows as usize,
                data,
            })
        }
        NagaTypeInner::Struct { members, .. } => {
            let mut fields = components;
            fields.resize_with(members.len(), || ShaderValue::Void);
            Some(ShaderValue::Struct(fields))
        }
        _ => Some(ShaderValue::Void),
    }
}

fn attribute_value_for_type(
    module: &NagaModule,
    ty: NagaHandle<NagaType>,
    value: [f32; 4],
) -> ShaderValue {
    match &module.types[ty].inner {
        NagaTypeInner::Scalar(scalar) => ShaderValue::Scalar(match scalar.kind {
            NagaScalarKind::Float => ShaderScalar::Float(value[0]),
            NagaScalarKind::Sint => ShaderScalar::Int(value[0] as i32),
            NagaScalarKind::Uint => ShaderScalar::UInt(value[0].max(0.0) as u32),
            NagaScalarKind::Bool => ShaderScalar::Bool(value[0] != 0.0),
            _ => ShaderScalar::Float(value[0]),
        }),
        NagaTypeInner::Vector { size, scalar } => ShaderValue::Vector(
            (0..(*size as usize))
                .map(|index| match scalar.kind {
                    NagaScalarKind::Float => ShaderScalar::Float(value[index]),
                    NagaScalarKind::Sint => ShaderScalar::Int(value[index] as i32),
                    NagaScalarKind::Uint => ShaderScalar::UInt(value[index].max(0.0) as u32),
                    NagaScalarKind::Bool => ShaderScalar::Bool(value[index] != 0.0),
                    _ => ShaderScalar::Float(value[index]),
                })
                .collect::<Vec<_>>(),
        ),
        _ => zero_value_for_type(module, ty),
    }
}

fn coerce_value_to_type(
    module: &NagaModule,
    value: ShaderValue,
    ty: NagaHandle<NagaType>,
) -> ShaderValue {
    match &module.types[ty].inner {
        NagaTypeInner::Scalar(scalar) => ShaderValue::Scalar(cast_scalar(
            shader_value_to_scalar(&value).unwrap_or(default_scalar_for_kind(scalar.kind)),
            scalar.kind,
        )),
        NagaTypeInner::Vector { size, scalar } => {
            let mut lanes = shader_value_to_lanes(&value)
                .unwrap_or_default()
                .into_iter()
                .map(|lane| cast_scalar(lane, scalar.kind))
                .collect::<Vec<_>>();
            lanes.resize(*size as usize, default_scalar_for_kind(scalar.kind));
            ShaderValue::Vector(lanes)
        }
        NagaTypeInner::Matrix { columns, rows, .. } => match value {
            ShaderValue::Matrix { data, .. } => ShaderValue::Matrix {
                columns: *columns as usize,
                rows: *rows as usize,
                data,
            },
            other => {
                let mut data = shader_value_to_lanes(&other)
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|lane| shader_scalar_to_f32(&lane))
                    .collect::<Vec<_>>();
                data.resize((*columns as usize) * (*rows as usize), 0.0);
                ShaderValue::Matrix {
                    columns: *columns as usize,
                    rows: *rows as usize,
                    data,
                }
            }
        },
        _ => value,
    }
}

fn default_scalar_for_kind(kind: NagaScalarKind) -> ShaderScalar {
    match kind {
        NagaScalarKind::Float => ShaderScalar::Float(0.0),
        NagaScalarKind::Sint => ShaderScalar::Int(0),
        NagaScalarKind::Uint => ShaderScalar::UInt(0),
        NagaScalarKind::Bool => ShaderScalar::Bool(false),
        _ => ShaderScalar::Float(0.0),
    }
}

fn cast_scalar(value: ShaderScalar, kind: NagaScalarKind) -> ShaderScalar {
    match kind {
        NagaScalarKind::Float => ShaderScalar::Float(shader_scalar_to_f32(&value).unwrap_or(0.0)),
        NagaScalarKind::Sint => ShaderScalar::Int(shader_scalar_to_i32(&value).unwrap_or(0)),
        NagaScalarKind::Uint => {
            ShaderScalar::UInt(shader_scalar_to_i32(&value).unwrap_or(0).max(0) as u32)
        }
        NagaScalarKind::Bool => ShaderScalar::Bool(shader_scalar_to_bool(&value)),
        _ => value,
    }
}

fn shader_scalar_to_f32(value: &ShaderScalar) -> Option<f32> {
    Some(match value {
        ShaderScalar::Float(value) => *value,
        ShaderScalar::Int(value) => *value as f32,
        ShaderScalar::UInt(value) => *value as f32,
        ShaderScalar::Bool(value) => u32::from(*value) as f32,
    })
}

fn shader_scalar_to_i32(value: &ShaderScalar) -> Option<i32> {
    Some(match value {
        ShaderScalar::Float(value) => *value as i32,
        ShaderScalar::Int(value) => *value,
        ShaderScalar::UInt(value) => *value as i32,
        ShaderScalar::Bool(value) => i32::from(*value),
    })
}

fn shader_scalar_to_bool(value: &ShaderScalar) -> bool {
    match value {
        ShaderScalar::Float(value) => *value != 0.0,
        ShaderScalar::Int(value) => *value != 0,
        ShaderScalar::UInt(value) => *value != 0,
        ShaderScalar::Bool(value) => *value,
    }
}

fn shader_value_to_scalar(value: &ShaderValue) -> Option<ShaderScalar> {
    match value {
        ShaderValue::Scalar(value) => Some(value.clone()),
        ShaderValue::Vector(values) => values.first().cloned(),
        _ => None,
    }
}

fn shader_value_to_lanes(value: &ShaderValue) -> Option<Vec<ShaderScalar>> {
    match value {
        ShaderValue::Scalar(value) => Some(vec![value.clone()]),
        ShaderValue::Vector(values) => Some(values.clone()),
        ShaderValue::Matrix { data, .. } => Some(
            data.iter()
                .copied()
                .map(ShaderScalar::Float)
                .collect::<Vec<_>>(),
        ),
        _ => None,
    }
}

fn shader_value_to_f32(value: &ShaderValue) -> Option<f32> {
    shader_value_to_scalar(value).and_then(|scalar| shader_scalar_to_f32(&scalar))
}

fn shader_value_to_bool_ref(value: &ShaderValue) -> Option<bool> {
    shader_value_to_scalar(value).map(|scalar| shader_scalar_to_bool(&scalar))
}

fn shader_value_to_index(value: &ShaderValue) -> Option<usize> {
    shader_value_to_scalar(value)
        .and_then(|scalar| shader_scalar_to_i32(&scalar))
        .map(|value| value.max(0) as usize)
}

fn shader_value_to_sampler_unit(value: &ShaderValue) -> Option<usize> {
    match value {
        ShaderValue::Sampler2D(unit) => Some(*unit),
        _ => None,
    }
}

fn shader_value_to_vec_f32(value: &ShaderValue, count: usize) -> Option<Vec<f32>> {
    let lanes = shader_value_to_lanes(value)?;
    let mut out = lanes
        .into_iter()
        .filter_map(|lane| shader_scalar_to_f32(&lane))
        .collect::<Vec<_>>();
    if out.len() == 1 && count > 1 {
        out.resize(count, out[0]);
    } else if out.len() < count {
        let fill = out.last().copied().unwrap_or(0.0);
        out.resize(count, fill);
    }
    Some(out)
}

fn shader_value_to_vec4(value: ShaderValue) -> Option<[f32; 4]> {
    let values = shader_value_to_vec_f32(&value, 4)?;
    Some([values[0], values[1], values[2], values[3]])
}

fn access_value(value: ShaderValue, index: usize) -> ShaderValue {
    match value {
        ShaderValue::Vector(values) => values
            .get(index)
            .cloned()
            .map(ShaderValue::Scalar)
            .unwrap_or(ShaderValue::Void),
        ShaderValue::Matrix {
            columns,
            rows,
            data,
        } => {
            let start = index.saturating_mul(rows);
            let end = (start + rows).min(columns.saturating_mul(rows));
            ShaderValue::Vector(
                data[start..end]
                    .iter()
                    .copied()
                    .map(ShaderScalar::Float)
                    .collect::<Vec<_>>(),
            )
        }
        ShaderValue::Struct(fields) => fields.get(index).cloned().unwrap_or(ShaderValue::Void),
        ShaderValue::Array(values) => values.get(index).cloned().unwrap_or(ShaderValue::Void),
        ShaderValue::Pointer(pointer) => ShaderValue::Pointer(ShaderPointer::Access {
            base: Box::new(pointer),
            index,
        }),
        other => other,
    }
}

fn set_access_value(target: &mut ShaderValue, index: usize, value: ShaderValue) -> Option<()> {
    match target {
        ShaderValue::Vector(values) => {
            let scalar = shader_value_to_scalar(&value)?;
            if let Some(slot) = values.get_mut(index) {
                *slot = scalar;
                Some(())
            } else {
                None
            }
        }
        ShaderValue::Struct(fields) | ShaderValue::Array(fields) => {
            if let Some(slot) = fields.get_mut(index) {
                *slot = value;
                Some(())
            } else {
                None
            }
        }
        ShaderValue::Matrix { rows, data, .. } => {
            let values = shader_value_to_vec_f32(&value, *rows)?;
            let start = index.saturating_mul(*rows);
            for (offset, lane) in values.into_iter().enumerate() {
                if let Some(slot) = data.get_mut(start + offset) {
                    *slot = lane;
                }
            }
            Some(())
        }
        _ => None,
    }
}

fn swizzle_value(
    value: ShaderValue,
    size: usize,
    pattern: &[NagaSwizzleComponent; 4],
) -> Option<ShaderValue> {
    let lanes = shader_value_to_lanes(&value)?;
    Some(ShaderValue::Vector(
        (0..size)
            .map(|index| {
                let lane = match pattern[index] {
                    NagaSwizzleComponent::X => 0,
                    NagaSwizzleComponent::Y => 1,
                    NagaSwizzleComponent::Z => 2,
                    NagaSwizzleComponent::W => 3,
                };
                lanes.get(lane).cloned().unwrap_or(ShaderScalar::Float(0.0))
            })
            .collect::<Vec<_>>(),
    ))
}

fn interpolate_shader_value(
    a: &ShaderValue,
    b: &ShaderValue,
    c: &ShaderValue,
    bary: [f32; 3],
    inv_ws: [f32; 3],
    inv_w_sum: f32,
) -> ShaderValue {
    match (
        shader_value_to_lanes(a),
        shader_value_to_lanes(b),
        shader_value_to_lanes(c),
    ) {
        (Some(a_lanes), Some(b_lanes), Some(c_lanes))
            if a_lanes
                .iter()
                .all(|lane| matches!(lane, ShaderScalar::Float(_)))
                && b_lanes
                    .iter()
                    .all(|lane| matches!(lane, ShaderScalar::Float(_)))
                && c_lanes
                    .iter()
                    .all(|lane| matches!(lane, ShaderScalar::Float(_))) =>
        {
            let lane_count = a_lanes.len().max(b_lanes.len()).max(c_lanes.len());
            let mut lanes = Vec::with_capacity(lane_count);
            for index in 0..lane_count {
                let av =
                    shader_scalar_to_f32(a_lanes.get(index).unwrap_or(&ShaderScalar::Float(0.0)))
                        .unwrap_or(0.0);
                let bv =
                    shader_scalar_to_f32(b_lanes.get(index).unwrap_or(&ShaderScalar::Float(0.0)))
                        .unwrap_or(0.0);
                let cv =
                    shader_scalar_to_f32(c_lanes.get(index).unwrap_or(&ShaderScalar::Float(0.0)))
                        .unwrap_or(0.0);
                let value = (bary[0] * av * inv_ws[0]
                    + bary[1] * bv * inv_ws[1]
                    + bary[2] * cv * inv_ws[2])
                    / inv_w_sum;
                lanes.push(ShaderScalar::Float(value));
            }
            if lane_count == 1 {
                ShaderValue::Scalar(lanes[0].clone())
            } else {
                ShaderValue::Vector(lanes)
            }
        }
        _ => a.clone(),
    }
}

fn cast_shader_value(value: ShaderValue, kind: NagaScalarKind) -> ShaderValue {
    match value {
        ShaderValue::Scalar(value) => ShaderValue::Scalar(cast_scalar(value, kind)),
        ShaderValue::Vector(values) => ShaderValue::Vector(
            values
                .into_iter()
                .map(|value| cast_scalar(value, kind))
                .collect::<Vec<_>>(),
        ),
        other => other,
    }
}

fn apply_unary(op: NagaUnaryOperator, value: ShaderValue) -> Option<ShaderValue> {
    match op {
        NagaUnaryOperator::Negate => {
            let lanes = shader_value_to_lanes(&value)?;
            let values = lanes
                .into_iter()
                .map(|lane| ShaderScalar::Float(-shader_scalar_to_f32(&lane).unwrap_or(0.0)))
                .collect::<Vec<_>>();
            Some(if values.len() == 1 {
                ShaderValue::Scalar(values[0].clone())
            } else {
                ShaderValue::Vector(values)
            })
        }
        NagaUnaryOperator::LogicalNot => {
            let scalar = shader_value_to_scalar(&value)?;
            Some(ShaderValue::Scalar(ShaderScalar::Bool(
                !shader_scalar_to_bool(&scalar),
            )))
        }
        _ => None,
    }
}

fn apply_binary(
    module: &NagaModule,
    op: NagaBinaryOperator,
    left: ShaderValue,
    right: ShaderValue,
) -> Option<ShaderValue> {
    match op {
        NagaBinaryOperator::Multiply => multiply_shader_values(left, right),
        NagaBinaryOperator::Equal => Some(ShaderValue::Scalar(ShaderScalar::Bool(
            shader_values_equal(&left, &right),
        ))),
        NagaBinaryOperator::NotEqual => Some(ShaderValue::Scalar(ShaderScalar::Bool(
            !shader_values_equal(&left, &right),
        ))),
        NagaBinaryOperator::Less => compare_shader_values(left, right, |a, b| a < b),
        NagaBinaryOperator::LessEqual => compare_shader_values(left, right, |a, b| a <= b),
        NagaBinaryOperator::Greater => compare_shader_values(left, right, |a, b| a > b),
        NagaBinaryOperator::GreaterEqual => compare_shader_values(left, right, |a, b| a >= b),
        NagaBinaryOperator::LogicalAnd => Some(ShaderValue::Scalar(ShaderScalar::Bool(
            shader_value_to_bool_ref(&left).unwrap_or(false)
                && shader_value_to_bool_ref(&right).unwrap_or(false),
        ))),
        NagaBinaryOperator::LogicalOr => Some(ShaderValue::Scalar(ShaderScalar::Bool(
            shader_value_to_bool_ref(&left).unwrap_or(false)
                || shader_value_to_bool_ref(&right).unwrap_or(false),
        ))),
        _ => {
            let left_ty = infer_kind_from_value(module, &left);
            apply_numeric_binary(op, left, right, left_ty)
        }
    }
}

fn infer_kind_from_value(_module: &NagaModule, value: &ShaderValue) -> NagaScalarKind {
    match shader_value_to_scalar(value) {
        Some(ShaderScalar::Float(_)) | None => NagaScalarKind::Float,
        Some(ShaderScalar::Int(_)) => NagaScalarKind::Sint,
        Some(ShaderScalar::UInt(_)) => NagaScalarKind::Uint,
        Some(ShaderScalar::Bool(_)) => NagaScalarKind::Bool,
    }
}

fn apply_numeric_binary(
    op: NagaBinaryOperator,
    left: ShaderValue,
    right: ShaderValue,
    kind: NagaScalarKind,
) -> Option<ShaderValue> {
    let left_lanes = shader_value_to_vec_f32(&left, shader_value_to_lanes(&left)?.len())?;
    let mut right_lanes = shader_value_to_vec_f32(&right, shader_value_to_lanes(&right)?.len())?;
    let lane_count = left_lanes.len().max(right_lanes.len());
    let mut out = Vec::with_capacity(lane_count);
    if right_lanes.len() == 1 && lane_count > 1 {
        right_lanes.resize(lane_count, right_lanes[0]);
    }
    let mut left_lanes = left_lanes;
    if left_lanes.len() == 1 && lane_count > 1 {
        left_lanes.resize(lane_count, left_lanes[0]);
    }
    for index in 0..lane_count {
        let lhs = *left_lanes.get(index).unwrap_or(&0.0);
        let rhs = *right_lanes.get(index).unwrap_or(&0.0);
        let value = match op {
            NagaBinaryOperator::Add => lhs + rhs,
            NagaBinaryOperator::Subtract => lhs - rhs,
            NagaBinaryOperator::Divide => {
                if rhs.abs() < 1e-6 {
                    0.0
                } else {
                    lhs / rhs
                }
            }
            NagaBinaryOperator::Modulo => {
                if rhs.abs() < 1e-6 {
                    0.0
                } else {
                    lhs % rhs
                }
            }
            _ => lhs,
        };
        out.push(cast_scalar(ShaderScalar::Float(value), kind));
    }
    Some(if out.len() == 1 {
        ShaderValue::Scalar(out[0].clone())
    } else {
        ShaderValue::Vector(out)
    })
}

fn multiply_shader_values(left: ShaderValue, right: ShaderValue) -> Option<ShaderValue> {
    match (left.clone(), right.clone()) {
        (
            ShaderValue::Matrix {
                columns,
                rows,
                data,
            },
            ShaderValue::Vector(values),
        ) => {
            let input = values
                .iter()
                .map(|value| shader_scalar_to_f32(value).unwrap_or(0.0))
                .collect::<Vec<_>>();
            let mut out = vec![0.0; rows];
            for column in 0..columns {
                let scalar = input.get(column).copied().unwrap_or(0.0);
                for row in 0..rows {
                    out[row] += data[column * rows + row] * scalar;
                }
            }
            Some(ShaderValue::Vector(
                out.into_iter().map(ShaderScalar::Float).collect::<Vec<_>>(),
            ))
        }
        (
            ShaderValue::Matrix {
                columns: left_columns,
                rows: left_rows,
                data: left_data,
            },
            ShaderValue::Matrix {
                columns: right_columns,
                rows: right_rows,
                data: right_data,
            },
        ) => {
            if left_columns != right_rows {
                return None;
            }
            let mut out = vec![0.0; right_columns * left_rows];
            for column in 0..right_columns {
                for row in 0..left_rows {
                    let mut sum = 0.0;
                    for inner in 0..left_columns {
                        sum += left_data[inner * left_rows + row]
                            * right_data[column * right_rows + inner];
                    }
                    out[column * left_rows + row] = sum;
                }
            }
            Some(ShaderValue::Matrix {
                columns: right_columns,
                rows: left_rows,
                data: out,
            })
        }
        (ShaderValue::Matrix { .. }, ShaderValue::Scalar(_))
        | (ShaderValue::Scalar(_), ShaderValue::Matrix { .. })
        | (ShaderValue::Vector(_), ShaderValue::Scalar(_))
        | (ShaderValue::Scalar(_), ShaderValue::Vector(_))
        | (ShaderValue::Vector(_), ShaderValue::Vector(_))
        | (ShaderValue::Scalar(_), ShaderValue::Scalar(_)) => apply_numeric_binary(
            NagaBinaryOperator::Multiply,
            left,
            right,
            NagaScalarKind::Float,
        ),
        _ => None,
    }
}

fn compare_shader_values(
    left: ShaderValue,
    right: ShaderValue,
    compare: impl Fn(f32, f32) -> bool,
) -> Option<ShaderValue> {
    Some(ShaderValue::Scalar(ShaderScalar::Bool(compare(
        shader_value_to_f32(&left)?,
        shader_value_to_f32(&right)?,
    ))))
}

fn shader_values_equal(left: &ShaderValue, right: &ShaderValue) -> bool {
    match (left, right) {
        (ShaderValue::Scalar(left), ShaderValue::Scalar(right)) => {
            shader_scalar_to_f32(left) == shader_scalar_to_f32(right)
        }
        (ShaderValue::Vector(left), ShaderValue::Vector(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .zip(right.iter())
                    .all(|(left, right)| shader_scalar_to_f32(left) == shader_scalar_to_f32(right))
        }
        _ => false,
    }
}

fn apply_relational(fun: NagaRelationalFunction, argument: ShaderValue) -> Option<ShaderValue> {
    match fun {
        NagaRelationalFunction::All => {
            let lanes = shader_value_to_lanes(&argument)?;
            Some(ShaderValue::Scalar(ShaderScalar::Bool(
                lanes.iter().all(shader_scalar_to_bool),
            )))
        }
        NagaRelationalFunction::Any => {
            let lanes = shader_value_to_lanes(&argument)?;
            Some(ShaderValue::Scalar(ShaderScalar::Bool(
                lanes.iter().any(shader_scalar_to_bool),
            )))
        }
        _ => None,
    }
}

fn apply_math(
    fun: NagaMathFunction,
    arg: ShaderValue,
    arg1: Option<ShaderValue>,
    arg2: Option<ShaderValue>,
    _arg3: Option<ShaderValue>,
) -> Option<ShaderValue> {
    match fun {
        NagaMathFunction::Dot => {
            let a = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            let b_value = arg1?;
            let b = shader_value_to_vec_f32(&b_value, a.len())?;
            Some(ShaderValue::Scalar(ShaderScalar::Float(
                a.iter().zip(b.iter()).map(|(a, b)| a * b).sum(),
            )))
        }
        NagaMathFunction::Length => {
            let a = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            Some(ShaderValue::Scalar(ShaderScalar::Float(
                a.iter().map(|value| value * value).sum::<f32>().sqrt(),
            )))
        }
        NagaMathFunction::Normalize => {
            let a = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            let length = a.iter().map(|value| value * value).sum::<f32>().sqrt();
            if length.abs() < 1e-6 {
                Some(arg)
            } else {
                Some(ShaderValue::Vector(
                    a.into_iter()
                        .map(|value| ShaderScalar::Float(value / length))
                        .collect::<Vec<_>>(),
                ))
            }
        }
        NagaMathFunction::Cross => {
            let a = shader_value_to_vec_f32(&arg, 3)?;
            let b = shader_value_to_vec_f32(&arg1?, 3)?;
            Some(ShaderValue::Vector(vec![
                ShaderScalar::Float(a[1] * b[2] - a[2] * b[1]),
                ShaderScalar::Float(a[2] * b[0] - a[0] * b[2]),
                ShaderScalar::Float(a[0] * b[1] - a[1] * b[0]),
            ]))
        }
        NagaMathFunction::Distance => {
            let a = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            let b = shader_value_to_vec_f32(&arg1?, a.len())?;
            Some(ShaderValue::Scalar(ShaderScalar::Float(
                a.iter()
                    .zip(b.iter())
                    .map(|(a, b)| (a - b) * (a - b))
                    .sum::<f32>()
                    .sqrt(),
            )))
        }
        NagaMathFunction::Reflect => {
            let i = shader_value_to_vec_f32(&arg, 3)?;
            let n = shader_value_to_vec_f32(&arg1?, 3)?;
            let dot = i.iter().zip(n.iter()).map(|(a, b)| a * b).sum::<f32>();
            Some(ShaderValue::Vector(
                i.iter()
                    .zip(n.iter())
                    .map(|(i, n)| ShaderScalar::Float(i - 2.0 * dot * n))
                    .collect::<Vec<_>>(),
            ))
        }
        NagaMathFunction::Min => map_binary_float(arg, arg1?, f32::min),
        NagaMathFunction::Max => map_binary_float(arg, arg1?, f32::max),
        NagaMathFunction::Clamp => {
            let min_value = arg1?;
            let max_value = arg2?;
            let values = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            let mins = shader_value_to_vec_f32(&min_value, values.len())?;
            let maxs = shader_value_to_vec_f32(&max_value, values.len())?;
            Some(ShaderValue::Vector(
                values
                    .into_iter()
                    .enumerate()
                    .map(|(index, value)| {
                        ShaderScalar::Float(value.clamp(mins[index], maxs[index]))
                    })
                    .collect::<Vec<_>>(),
            ))
        }
        NagaMathFunction::Mix => {
            let a = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            let b = shader_value_to_vec_f32(&arg1?, a.len())?;
            let t = shader_value_to_vec_f32(&arg2?, a.len())?;
            Some(ShaderValue::Vector(
                a.iter()
                    .zip(b.iter())
                    .zip(t.iter())
                    .map(|((a, b), t)| ShaderScalar::Float(a + (b - a) * t))
                    .collect::<Vec<_>>(),
            ))
        }
        NagaMathFunction::Step => {
            let edge = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            let x = shader_value_to_vec_f32(&arg1?, edge.len())?;
            Some(ShaderValue::Vector(
                edge.iter()
                    .zip(x.iter())
                    .map(|(edge, x)| ShaderScalar::Float(if x < edge { 0.0 } else { 1.0 }))
                    .collect::<Vec<_>>(),
            ))
        }
        NagaMathFunction::SmoothStep => {
            let edge0 = shader_value_to_vec_f32(&arg, shader_value_to_lanes(&arg)?.len())?;
            let edge1 = shader_value_to_vec_f32(&arg1?, edge0.len())?;
            let x = shader_value_to_vec_f32(&arg2?, edge0.len())?;
            Some(ShaderValue::Vector(
                edge0
                    .iter()
                    .zip(edge1.iter())
                    .zip(x.iter())
                    .map(|((edge0, edge1), x)| {
                        let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
                        ShaderScalar::Float(t * t * (3.0 - 2.0 * t))
                    })
                    .collect::<Vec<_>>(),
            ))
        }
        NagaMathFunction::Abs => map_unary_float(arg, f32::abs),
        NagaMathFunction::Floor => map_unary_float(arg, f32::floor),
        NagaMathFunction::Ceil => map_unary_float(arg, f32::ceil),
        NagaMathFunction::Fract => map_unary_float(arg, f32::fract),
        NagaMathFunction::Sign => map_unary_float(arg, f32::signum),
        NagaMathFunction::Sqrt => map_unary_float(arg, f32::sqrt),
        NagaMathFunction::InverseSqrt => map_unary_float(arg, |value| 1.0 / value.sqrt()),
        NagaMathFunction::Exp => map_unary_float(arg, f32::exp),
        NagaMathFunction::Exp2 => map_unary_float(arg, f32::exp2),
        NagaMathFunction::Log => map_unary_float(arg, f32::ln),
        NagaMathFunction::Log2 => map_unary_float(arg, f32::log2),
        NagaMathFunction::Pow => map_binary_float(arg, arg1?, f32::powf),
        NagaMathFunction::Sin => map_unary_float(arg, f32::sin),
        NagaMathFunction::Cos => map_unary_float(arg, f32::cos),
        NagaMathFunction::Tan => map_unary_float(arg, f32::tan),
        NagaMathFunction::Asin => map_unary_float(arg, f32::asin),
        NagaMathFunction::Acos => map_unary_float(arg, f32::acos),
        NagaMathFunction::Atan => map_unary_float(arg, f32::atan),
        NagaMathFunction::Atan2 => map_binary_float(arg, arg1?, f32::atan2),
        NagaMathFunction::Radians => map_unary_float(arg, f32::to_radians),
        NagaMathFunction::Degrees => map_unary_float(arg, f32::to_degrees),
        _ => None,
    }
}

fn map_unary_float(value: ShaderValue, map: impl Fn(f32) -> f32) -> Option<ShaderValue> {
    let lanes = shader_value_to_vec_f32(&value, shader_value_to_lanes(&value)?.len())?;
    let mapped = lanes
        .into_iter()
        .map(|value| ShaderScalar::Float(map(value)))
        .collect::<Vec<_>>();
    Some(if mapped.len() == 1 {
        ShaderValue::Scalar(mapped[0].clone())
    } else {
        ShaderValue::Vector(mapped)
    })
}

fn map_binary_float(
    left: ShaderValue,
    right: ShaderValue,
    map: impl Fn(f32, f32) -> f32,
) -> Option<ShaderValue> {
    let left_values = shader_value_to_vec_f32(&left, shader_value_to_lanes(&left)?.len())?;
    let right_values = shader_value_to_vec_f32(&right, left_values.len())?;
    let mapped = left_values
        .iter()
        .zip(right_values.iter())
        .map(|(left, right)| ShaderScalar::Float(map(*left, *right)))
        .collect::<Vec<_>>();
    Some(if mapped.len() == 1 {
        ShaderValue::Scalar(mapped[0].clone())
    } else {
        ShaderValue::Vector(mapped)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalized_legacy_glsl_compiles_to_naga_modules() {
        let vertex_source = r#"
            attribute vec2 position;
            attribute vec3 normal;
            varying vec3 vNormal;
            void main() {
                vNormal = normal;
                gl_Position = vec4(position, 0.0, 1.0);
            }
            "#;
        let fragment_source = r#"
            precision mediump float;
            varying vec3 vNormal;
            uniform vec3 lightDir;
            void main() {
                float d = max(dot(normalize(vNormal), normalize(lightDir)), 0.0);
                gl_FragColor = vec4(d, d, d, 1.0);
            }
            "#;
        let vertex_declarations = parse_shader_declarations(vertex_source, ShaderStageTag::Vertex);
        let fragment_declarations =
            parse_shader_declarations(fragment_source, ShaderStageTag::Fragment);
        let normalized_vertex =
            normalize_legacy_glsl(vertex_source, ShaderStageTag::Vertex, &vertex_declarations)
                .expect("vertex shader should normalize");
        let normalized_fragment = normalize_legacy_glsl(
            fragment_source,
            ShaderStageTag::Fragment,
            &fragment_declarations,
        )
        .expect("fragment shader should normalize");

        assert!(
            naga_compile_module(VERTEX_SHADER, normalized_vertex.as_str()).is_some(),
            "vertex normalized source:\n{normalized_vertex}\nerror: {:?}",
            naga_compile_error(VERTEX_SHADER, normalized_vertex.as_str())
        );
        assert!(
            naga_compile_module(FRAGMENT_SHADER, normalized_fragment.as_str()).is_some(),
            "fragment normalized source:\n{normalized_fragment}\nerror: {:?}",
            naga_compile_error(FRAGMENT_SHADER, normalized_fragment.as_str())
        );

        let vertex_module =
            naga_compile_module(VERTEX_SHADER, normalized_vertex.as_str()).expect("vertex module");
        let vertex_entry = &vertex_module.entry_points[0];
        assert!(
            vertex_entry.function.result.is_some(),
            "vertex entry should expose a result: {vertex_entry:#?}"
        );
    }

    #[test]
    fn executes_vertex_entry_point_and_emits_position_and_varyings() {
        let vertex_source = r#"
            attribute vec2 position;
            attribute vec3 normal;
            varying vec3 vNormal;
            void main() {
                vNormal = normal;
                gl_Position = vec4(position, 0.0, 1.0);
            }
        "#;
        let declarations = parse_shader_declarations(vertex_source, ShaderStageTag::Vertex);
        let normalized =
            normalize_legacy_glsl(vertex_source, ShaderStageTag::Vertex, &declarations)
                .expect("vertex shader should normalize");
        let module = naga_compile_module(VERTEX_SHADER, normalized.as_str())
            .expect("vertex module should parse");
        let executable = ProgramExecutable {
            vertex: ShaderExecutable {
                entry_point_index: 0,
                module: module.clone(),
            },
            fragment: ShaderExecutable {
                entry_point_index: 0,
                module,
            },
        };
        let mut attribute_locations = HashMap::new();
        attribute_locations.insert("position".to_string(), 0);
        attribute_locations.insert("normal".to_string(), 1);
        let program = ProgramObject {
            linked: true,
            attribute_locations,
            executable: Some(executable.clone()),
            ..ProgramObject::default()
        };
        let mut vao = VertexArrayObject::default();
        vao.attributes.insert(
            0,
            VertexAttribState {
                buffer_id: 1,
                size: 2,
                data_type: FLOAT,
                normalized: false,
                stride: 0,
                offset: 0,
                enabled: true,
                current_value: [0.0, 0.0, 0.0, 1.0],
            },
        );
        vao.attributes.insert(
            1,
            VertexAttribState {
                buffer_id: 2,
                size: 3,
                data_type: FLOAT,
                normalized: false,
                stride: 0,
                offset: 0,
                enabled: true,
                current_value: [0.0, 0.0, 0.0, 1.0],
            },
        );
        let mut buffers = HashMap::new();
        buffers.insert(
            1,
            BufferObject {
                data: [(-1.0f32).to_le_bytes(), (-1.0f32).to_le_bytes()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>(),
                target: ARRAY_BUFFER,
                usage: 0,
            },
        );
        buffers.insert(
            2,
            BufferObject {
                data: [
                    (-1.0f32).to_le_bytes(),
                    0.0f32.to_le_bytes(),
                    0.0f32.to_le_bytes(),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>(),
                target: ARRAY_BUFFER,
                usage: 0,
            },
        );

        let outputs = execute_vertex_shader(&executable, &program, 0, &vao, &buffers)
            .expect("vertex execution should succeed");
        assert_eq!(
            outputs.clip_position,
            [-1.0, -1.0, 0.0, 1.0],
            "{outputs:#?}"
        );
        let normal = outputs
            .varyings_by_location
            .get(&0)
            .and_then(|value| shader_value_to_vec_f32(value, 3))
            .expect("normal varying should exist");
        assert_eq!(normal, vec![-1.0, 0.0, 0.0], "{outputs:#?}");
    }
}
