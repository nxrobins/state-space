// Compare the public declarations emitted by each SDK build without loading either runtime.
type Equal<A,B> = (<T>()=>T extends A ? 1 : 2) extends (<T>()=>T extends B ? 1 : 2)
  ? (<T>()=>T extends B ? 1 : 2) extends (<T>()=>T extends A ? 1 : 2) ? true : false : false;
type Check<E extends true> = E;
import type * as OldR from '../../prior/dist/sdk/types/experimental/reactive-materials.js';
import type * as NewR from '../../revised/dist/sdk/types/experimental/reactive-materials.js';
type SameReactiveWorkerQuery3D = Check<Equal<OldR.ReactiveWorkerQuery3D, NewR.ReactiveWorkerQuery3D>>;
type SameReactiveWorkerQueryResult3D = Check<Equal<OldR.ReactiveWorkerQueryResult3D, NewR.ReactiveWorkerQueryResult3D>>;
type SameReactiveWorkerQueryBatch3D = Check<Equal<OldR.ReactiveWorkerQueryBatch3D, NewR.ReactiveWorkerQueryBatch3D>>;
type SameReactiveQueryProgress3D = Check<Equal<OldR.ReactiveQueryProgress3D, NewR.ReactiveQueryProgress3D>>;
type SameReactiveExports = Check<Equal<keyof typeof OldR,keyof typeof NewR>>;
type ReactiveKind = Check<Equal<NewR.ReactiveWorkerQuery3D['kind'], 'fit'|'support'|'raycast'|'sweep'|'exposure'>>;
type Reactive_fit = Check<Equal<Extract<NewR.ReactiveWorkerQuery3D, {kind:"fit"}>['request'], Extract<OldR.ReactiveWorkerQuery3D, {kind:"fit"}>['request']>>;
type Reactive_fit_result = Check<Equal<Extract<NewR.ReactiveWorkerQueryResult3D, {kind:"fit"}>['value'], Extract<OldR.ReactiveWorkerQueryResult3D, {kind:"fit"}>['value']>>;
type Reactive_support = Check<Equal<Extract<NewR.ReactiveWorkerQuery3D, {kind:"support"}>['request'], Extract<OldR.ReactiveWorkerQuery3D, {kind:"support"}>['request']>>;
type Reactive_support_result = Check<Equal<Extract<NewR.ReactiveWorkerQueryResult3D, {kind:"support"}>['value'], Extract<OldR.ReactiveWorkerQueryResult3D, {kind:"support"}>['value']>>;
type Reactive_raycast = Check<Equal<Extract<NewR.ReactiveWorkerQuery3D, {kind:"raycast"}>['request'], Extract<OldR.ReactiveWorkerQuery3D, {kind:"raycast"}>['request']>>;
type Reactive_raycast_result = Check<Equal<Extract<NewR.ReactiveWorkerQueryResult3D, {kind:"raycast"}>['value'], Extract<OldR.ReactiveWorkerQueryResult3D, {kind:"raycast"}>['value']>>;
type Reactive_sweep = Check<Equal<Extract<NewR.ReactiveWorkerQuery3D, {kind:"sweep"}>['request'], Extract<OldR.ReactiveWorkerQuery3D, {kind:"sweep"}>['request']>>;
type Reactive_sweep_result = Check<Equal<Extract<NewR.ReactiveWorkerQueryResult3D, {kind:"sweep"}>['value'], Extract<OldR.ReactiveWorkerQueryResult3D, {kind:"sweep"}>['value']>>;
type Reactive_exposure = Check<Equal<Extract<NewR.ReactiveWorkerQuery3D, {kind:"exposure"}>['request'], Extract<OldR.ReactiveWorkerQuery3D, {kind:"exposure"}>['request']>>;
type Reactive_exposure_result = Check<Equal<Extract<NewR.ReactiveWorkerQueryResult3D, {kind:"exposure"}>['value'], Extract<OldR.ReactiveWorkerQueryResult3D, {kind:"exposure"}>['value']>>;
// @ts-expect-error Invalid operation must not be assignable.
const badReactive: NewR.ReactiveWorkerQuery3D['kind'] = 'constructor';
import type * as OldT from '../../prior/dist/sdk/types/experimental/tactical-session.js';
import type * as NewT from '../../revised/dist/sdk/types/experimental/tactical-session.js';
type SameTacticalWorkerQuery3D = Check<Equal<OldT.TacticalWorkerQuery3D, NewT.TacticalWorkerQuery3D>>;
type SameTacticalWorkerQueryResult3D = Check<Equal<OldT.TacticalWorkerQueryResult3D, NewT.TacticalWorkerQueryResult3D>>;
type SameTacticalWorkerQueryBatch3D = Check<Equal<OldT.TacticalWorkerQueryBatch3D, NewT.TacticalWorkerQueryBatch3D>>;
type SameTacticalWorkerPreviewQueryBatch3D = Check<Equal<OldT.TacticalWorkerPreviewQueryBatch3D, NewT.TacticalWorkerPreviewQueryBatch3D>>;
type SameTacticalExports = Check<Equal<keyof typeof OldT,keyof typeof NewT>>;
type TacticalKind = Check<Equal<NewT.TacticalWorkerQuery3D['kind'], 'fit'|'support'|'raycast'|'sweep'|'exposure'>>;
type Tactical_fit = Check<Equal<Extract<NewT.TacticalWorkerQuery3D, {kind:"fit"}>['request'], Extract<OldT.TacticalWorkerQuery3D, {kind:"fit"}>['request']>>;
type Tactical_fit_result = Check<Equal<Extract<NewT.TacticalWorkerQueryResult3D, {kind:"fit"}>['value'], Extract<OldT.TacticalWorkerQueryResult3D, {kind:"fit"}>['value']>>;
type Tactical_support = Check<Equal<Extract<NewT.TacticalWorkerQuery3D, {kind:"support"}>['request'], Extract<OldT.TacticalWorkerQuery3D, {kind:"support"}>['request']>>;
type Tactical_support_result = Check<Equal<Extract<NewT.TacticalWorkerQueryResult3D, {kind:"support"}>['value'], Extract<OldT.TacticalWorkerQueryResult3D, {kind:"support"}>['value']>>;
type Tactical_raycast = Check<Equal<Extract<NewT.TacticalWorkerQuery3D, {kind:"raycast"}>['request'], Extract<OldT.TacticalWorkerQuery3D, {kind:"raycast"}>['request']>>;
type Tactical_raycast_result = Check<Equal<Extract<NewT.TacticalWorkerQueryResult3D, {kind:"raycast"}>['value'], Extract<OldT.TacticalWorkerQueryResult3D, {kind:"raycast"}>['value']>>;
type Tactical_sweep = Check<Equal<Extract<NewT.TacticalWorkerQuery3D, {kind:"sweep"}>['request'], Extract<OldT.TacticalWorkerQuery3D, {kind:"sweep"}>['request']>>;
type Tactical_sweep_result = Check<Equal<Extract<NewT.TacticalWorkerQueryResult3D, {kind:"sweep"}>['value'], Extract<OldT.TacticalWorkerQueryResult3D, {kind:"sweep"}>['value']>>;
type Tactical_exposure = Check<Equal<Extract<NewT.TacticalWorkerQuery3D, {kind:"exposure"}>['request'], Extract<OldT.TacticalWorkerQuery3D, {kind:"exposure"}>['request']>>;
type Tactical_exposure_result = Check<Equal<Extract<NewT.TacticalWorkerQueryResult3D, {kind:"exposure"}>['value'], Extract<OldT.TacticalWorkerQueryResult3D, {kind:"exposure"}>['value']>>;
// @ts-expect-error Invalid operation must not be assignable.
const badTactical: NewT.TacticalWorkerQuery3D['kind'] = 'constructor';
