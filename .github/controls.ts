
afterAll(() => {
  const a=opposedPair(-0), b=opposedPair(-0);
  if (!Object.is(a[0].parcel.velocity[0],-0)||!Object.is(a[1].parcel.velocity[0],0))throw Error("signed zero");
  a[0].parcel.velocity[0]=4;
  a[0].parcel.orientation[0]=0.5;
  if (!Object.is(b[0].parcel.velocity[0],-0)||b[0].parcel.orientation[0]!==0||a[1].parcel.orientation[0]!==0)
    throw Error("shared pair input");
  const wall=()=>wallImpact(fixedBody(),[1,0,0],2,[0.5,0,0]);
  const x=wall(), y=wall();
  if(digest(x)!==digest(y))throw Error('unstable wall input');
  x.contacts[0].point[0]=0;
  x.bodies[0].inverseInertia[0]=1;
  if(digest(x)===digest(y)||digest(y)!==digest(wall()))throw Error('shared wall input');
  if(digest([-0])===digest([0])||digest([Infinity])===digest([null]))throw Error('numeric collision');
  const obj={};
  if(digest([obj,obj])===digest([{},{}]))throw Error('alias collision');
  digest({ get dt(){throw Error('probe read a getter')} });
  console.log('Independent checks passed: signed zero, particle ownership, wall ownership, numeric tags, aliases, getter safety');
});
