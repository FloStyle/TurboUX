export type Point={x:number;y:number};
export type AssetBindings=Record<string,string[]>;
export type Selection={screen:string;controls:string[]};
/** Transitional raw screen shape; runtime parseSpec remains authoritative. */
export interface Screen {id:string;controls:any[];initialFocus?:string;evidence?:unknown;[key:string]:any}
export interface WorkingProject {id:string;screens:Screen[];[key:string]:any}
export interface EditorMetadata {positions:Record<string,Point>;space?:'frames-v1';selection?:Selection;assets?:AssetBindings}
export interface ProjectState {working:WorkingProject;editor:EditorMetadata;revision:number}
export interface CommandPayloadMap {
 'scene.import.preview':Record<string,any>;'scene.import.apply':Record<string,any>;
 'project.export':{format:'project'|'scene'|'handoff'};'play.simulate':Record<string,any>;
 'model.batch':Record<string,any>;'project.fields':Record<string,any>;'project.order':Record<string,any>;'screen.fields':Record<string,any>;'controls.order':Record<string,any>;'screen.upsert':Record<string,any>;'screen.remove':Record<string,any>;'action.upsert':Record<string,any>;'action.remove':Record<string,any>;'setting.upsert':Record<string,any>;'setting.remove':Record<string,any>;'control.upsert':Record<string,any>;'control.remove':Record<string,any>;
 'input.entity.save':Record<string,any>;'input.entity.remove':Record<string,any>;'input.mapping.remove':Record<string,any>;'input.intent.remove':Record<string,any>;'input.decision.remove':Record<string,any>;
 'history.restore':{working:WorkingProject;editor:EditorMetadata};'layer.edit':Record<string,any>;'layer.boxes.set':Record<string,any>;
 'style.save':Record<string,any>;'style.apply':Record<string,any>;'style.remove':Record<string,any>;
 'guidance.save':Record<string,any>;'guidance.apply':Record<string,any>;'guidance.remove':Record<string,any>;'guidance.detach':Record<string,any>;
 'preset.save':Record<string,any>;'preset.remove':Record<string,any>;
 'input.mapping.set':Record<string,any>;'input.state.context.set':Record<string,any>;'input.action.patch':Record<string,any>;
 'input.import':Record<string,any>;'input.resolve':Record<string,any>;'input.conflicts':Record<string,any>;'input.query':Record<string,any>;'input.export':Record<string,any>;'input.screen.link':Record<string,any>;'input.intent.set':Record<string,any>;'input.decision.set':Record<string,any>;
 'assets.bind':{bindings:AssetBindings};'frame.move':{screen:string;x:number;y:number};'frames.move':{positions:Record<string,Point>};'frames.arrange':Record<string,never>;
 'selection.set':Selection;'project.replace':{working:WorkingProject};'screen.patch':{screen:string;fields:Partial<Record<'title'|'description'|'lane',string>>};
 'component.add':{screen:string;component:string;box?:Point&{width:number;height:number};label?:string;tab?:string;preset?:unknown};
 'elements.append':{screen:string;controls:Record<string,unknown>[]};'group.edit':Record<string,unknown>;'grid.edit':Record<string,unknown>;'scene.edit':Record<string,unknown>;
}
export type CommandName=keyof CommandPayloadMap;
export interface ProjectCommand<T extends CommandName=CommandName>{type:T;expectedRevision:number;origin:'human'|'assistant'|'import';summary:string;payload:CommandPayloadMap[T]}
export interface AssetRecord {id:string;sha256:string;bytes:number;mediaType:string;extension:string;metadata:{name:string;kind:'image'|'texture'|'font'|'model'|'capture';source:string;license:string;fontFamily?:string;unicodeRange?:string;capture?:Record<string,unknown>}}
