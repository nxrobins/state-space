// Compare the public declarations emitted by each SDK build without loading either runtime.
type Equal<A,B> = (<T>()=>T extends A ? 1 : 2) extends (<T>()=>T extends B ? 1 : 2)
  ? (<T>()=>T extends B ? 1 : 2) extends (<T>()=>T extends A ? 1 : 2) ? true : false : false;
type Check<E extends true> = E;
import type * as OldR from '../../prior/dist/sdk/types/experimental/reactive-materials.js';
import type * as NewR from '../../revised/dist/sdk/types/experimental/reactive-materials.js';
import type * as OldT from '../../prior/dist/sdk/types/experimental/tactical-session.js';
import type * as NewT from '../../revised/dist/sdk/types/experimental/tactical-session.js';
type SameExportsT = Check<Equal<keyof typeof OldT,keyof typeof NewT>>;
type SameChangedCells3D = Check<Equal<OldT.ChangedCells3D,NewT.ChangedCells3D>>;
type SameChangeChannel3D = Check<Equal<OldT.ChangeChannel3D,NewT.ChangeChannel3D>>;
type SameChangeTarget3D = Check<Equal<OldT.ChangeTarget3D,NewT.ChangeTarget3D>>;
type SameGeometryStamp3D = Check<Equal<OldT.GeometryStamp3D,NewT.GeometryStamp3D>>;
type SameDomainChangeReport3D = Check<Equal<OldT.DomainChangeReport3D,NewT.DomainChangeReport3D>>;
type SameGameplayChangeReport3D = Check<Equal<OldT.GameplayChangeReport3D,NewT.GameplayChangeReport3D>>;
type SameChangeReportOptions3D = Check<Equal<OldT.ChangeReportOptions3D,NewT.ChangeReportOptions3D>>;
type SameActionJournal3D = Check<Equal<OldT.ActionJournal3D,NewT.ActionJournal3D>>;
type SamePathJournal3D = Check<Equal<OldT.PathJournal3D,NewT.PathJournal3D>>;
type SameMotionJournal3D = Check<Equal<OldT.MotionJournal3D,NewT.MotionJournal3D>>;
type SameTickMovement3D = Check<Equal<OldT.TickMovement3D,NewT.TickMovement3D>>;
type SameTranslationMovement3D = Check<Equal<OldT.TranslationMovement3D,NewT.TranslationMovement3D>>;
type SameExportsR = Check<Equal<keyof typeof OldR,keyof typeof NewR>>;
type SameReactiveChangeReport3D = Check<Equal<OldR.ReactiveChangeReport3D,NewR.ReactiveChangeReport3D>>;
type SameReactiveChangeOptions3D = Check<Equal<OldR.ReactiveChangeOptions3D,NewR.ReactiveChangeOptions3D>>;
type SameReactiveChangeProgress3D = Check<Equal<OldR.ReactiveChangeProgress3D,NewR.ReactiveChangeProgress3D>>;
type SameReactiveChangeJob3D = Check<Equal<OldR.ReactiveChangeJob3D,NewR.ReactiveChangeJob3D>>;
type SameReactiveChangeChannel3D = Check<Equal<OldR.ReactiveChangeChannel3D,NewR.ReactiveChangeChannel3D>>;
type SameReactiveChangedCells3D = Check<Equal<OldR.ReactiveChangedCells3D,NewR.ReactiveChangedCells3D>>;
type SameChannels=Check<Equal<typeof OldR.REACTIVE_CHANGE_CHANNELS_3D, typeof NewR.REACTIVE_CHANGE_CHANNELS_3D>>;
// @ts-expect-error Only reactive reports have the additional packed channel.
const channel: NewT.ChangeChannel3D='packed';
// @ts-expect-error A preview requires the complete identity.
const partial: NewT.ChangeTarget3D={kind:'preview',branchId:0};
// @ts-expect-error An incomplete run cannot be represented.
const run: NewR.ReactiveChangedCells3D['runs']=[[42]];
