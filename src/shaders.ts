// Colors here and in FTF's diagnostic palettes are display encoded.
export const vertex = /* glsl */ `
attribute float waterLevel;
uniform sampler2D heights;
uniform float n, stepSize, exaggeration;
uniform vec3 sun;
uniform bool water, shadowed;
varying vec3 point, norm;
varying vec2 coord;
varying float light, depth;

float heightAt(vec2 p) {
  return texture2D(heights, (p+.5)/n).r;
}

void main() {
  coord = uv;
  norm = normalize(normal / vec3(1.,exaggeration,1.));
  point = position;
  vec2 ij = uv*n-.5;
  float level = waterLevel;
  depth = level - position.y;
  if (water) point.y = level;
  // The horizon towards the sun, evaluated at grid vertices in world units.
  light=1.;
  if (shadowed) {
    float horizon=-1.;
    float receiver=water ? level : heightAt(ij);
    vec2 dir=normalize(sun.xz);
    float dist=1.;
    for(int i=0;i<35;i++){
      vec2 q=ij+dir*dist;
      if(any(lessThan(q,vec2(0.)))||any(greaterThanEqual(q,vec2(n))))break;
      float angle=(heightAt(q)-receiver)*exaggeration/(stepSize*dist);
      horizon=max(horizon,angle-.65/dist);
      dist=dist*1.115+1.;
    }
    float tangent=sun.y/length(sun.xz);
    light=1.-smoothstep(tangent-.115,tangent+.115,horizon);
  }
  gl_Position=projectionMatrix*modelViewMatrix*vec4(point.x,point.y*exaggeration,point.z,1.);
}
`;

export const fragment = /* glsl */ `
uniform sampler2D colors;
uniform bool water, natural, contour, blocks, shaded;
uniform vec3 sun;
uniform float sea, snow, exaggeration, span, interval;
varying vec3 point, norm;
varying vec2 coord;
varying float light, depth;

float hash(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float noise(vec2 p){
  vec2 a=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(a),hash(a+vec2(1,0)),f.x),mix(hash(a+vec2(0,1)),hash(a+vec2(1)),f.x),f.y);
}

void main(){
  vec3 pos=point*vec3(1.,exaggeration,1.);
  vec3 N=blocks && !water ? normalize(cross(dFdx(pos),dFdy(pos))) : normalize(norm);
  if(!gl_FrontFacing)N=-N;
  vec3 viewDir=normalize(cameraPosition-pos);
  float height=point.y;
  float direct=max(dot(N,sun),0.)*light;
  vec3 col;
  if (water) {
    if(depth<.02) discard;
    vec2 p=point.xz;
    float ripple=noise(p*vec2(.057,.25))-.5;
    vec3 reflection=normalize(vec3(.04*ripple,1.,.08*ripple));
    float spec=pow(max(dot(normalize(viewDir+sun),reflection),0.),80.);
    float fresnel=pow(1.-max(0.,dot(viewDir,reflection)),3.);
    col=mix(vec3(.27,.65,.62),vec3(.055,.27,.36),1.-exp(-depth*.05));
    col+=vec3(.38,.47,.52)*fresnel+vec3(.76,.75,.61)*spec*light+ripple*.027;
    col*=.65+.35*light;
  } else if (natural) {
    vec2 p=point.xz+vec2(point.y*.17,point.y*.26);
    float a=noise(.018*p);
    float b=noise(.077*p);
    float c=noise(.34*p);
    float detail=(a-.5)*.48+(b-.5)*.32+(c-.5)*.20;
    float t=(height-sea)/max(20.,snow-sea);
    float steep=1.-max(0.,N.y);
    vec3 grass=mix(vec3(.16,.32,.195),vec3(.43,.56,.29),smoothstep(.02,.68,t+detail*.34));
    grass=mix(grass,vec3(.66,.59,.38),smoothstep(.56,.90,t+detail*.19));
    grass=mix(grass,vec3(.79,.73,.55),1.-smoothstep(1.,9.,height-sea+detail*3.));
    vec3 stone=mix(vec3(.38,.38,.355),vec3(.63,.60,.54),a*.5+.5*b);
    stone+=.06*(noise(p*.19+vec2(height*.035,0.))-.5);
    col=mix(grass,stone,smoothstep(.24,.62,steep+detail*.30+smoothstep(.62,1.,t)*.35));
    float frost=smoothstep(-26.,22.,height-snow+detail*68.-max(0.,steep-.24)*168.);
    col=mix(col,vec3(.93,.96,.99),frost);
    col+=detail*.17+(c-.5)*.039;
  } else {
    col=texture2D(colors,coord).rgb;
  }
  if(!water && shaded){
    vec3 ambient=vec3(.45,.52,.64)*(.64+.36*max(N.y,0.));
    col*=ambient+vec3(.79,.73,.59)*direct;
    col+=.03*vec3(.48,.65,.84)*(1.-direct);
  }
  if(contour && !water){
    float k=height/interval;
    float fw=max(fwidth(k),.0001);
    float stroke=1.-smoothstep(0.,.96,abs(fract(k+.5)-.5)/fw);
    col*=1.-.52*stroke*(1.-smoothstep(.35,.8,fw));
  }
  float air=smoothstep(1.,2.3,length(cameraPosition-pos)/span);
  if (natural && shaded) col=mix(col,vec3(.63,.75,.81),air*.21);
  gl_FragColor=vec4(col,1.);
}
`;
