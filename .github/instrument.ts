function tracedFreeze(group, value) {
  for(const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
    const original=descriptor.value;
    if(typeof original!=='function') continue;
    value[name]=function(...args) {
      globalThis.__transaction?.(group,'call:'+name,value,args,undefined);
      try{
        const result=Reflect.apply(original,this,args);
        globalThis.__transaction?.(group,name,value,[],result);
        return result;
      } catch(error) {
        globalThis.__transaction?.(group,name,value,[],error,true);
        throw error;
      }
    }
  }
  return Object.freeze(value);
}
