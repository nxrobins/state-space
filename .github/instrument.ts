
let serialProbe=0;
export function createFluidReferenceJob3D(...args) {
  const observe=globalThis.__fluidRecord;
  if (!observe) return originalFluidJob(...args);
  const id=++serialProbe;
  observe("input",id,args);
  let job;
  try { job=originalFluidJob(...args); }
  catch(error){ observe("reject",id,args,undefined,error); throw error; }
  observe("created",id,args);
  function method(name){
    return (...values)=>{
      try {
        const result = Reflect.apply(job[name],job,values);
        observe(name,id,values,result);
        return result;
      } catch(error) {
        observe(name,id,values,undefined,error);
        throw error;
      }
    };
  }
  return Object.freeze({progress:method("progress"), advance:method("advance"),
    cancel:method("cancel"),result:method("result")});
}
