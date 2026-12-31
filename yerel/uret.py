"""PDFium başlık dosyalarından, uygulamanın çağırdığı işlevlerin Node bağlarını üretir."""
import re,glob,os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
t=open('../../node_modules/@embedpdf/pdfium/dist/index.d.ts',encoding='utf8').read()
sig={m[0]:(re.findall(r'"([^"]+)"',m[1]),m[2].strip('"')) for m in re.findall(r'readonly (\w+): readonly \[readonly \[([^\]]*)\], ([^\]]+)\]',t)}
used=set()
for f in glob.glob('../src/**/*.ts',recursive=True)+glob.glob('../tests/*.ts'): used|=set(re.findall(r'\b((?:FPDF|FORM_|EPDF|FSDK)\w+)\b',open(f,encoding='utf8').read()))
hdr=re.sub(r'//.*','','\n'.join(open(f,encoding='utf8').read() for f in sorted(glob.glob(os.environ['KAYNAK'] + '/rtx/include/*.h'))))
decl={m[2]:(re.sub(r'\s+',' ',m[1]).strip(),re.sub(r'\s+',' ',m[3]).strip()) for m in re.finditer(r'FPDF_EXPORT\s+([\w\s\*]+?)\s*FPDF_CALLCONV\s*(\w+)\s*\(([^;]*?)\)\s*;',hdr)}
INT={'int','FPDF_BOOL','unsigned int','unsigned long','uint32_t','FPDF_DWORD','size_t'}
hand=set(re.findall(r'typedef\s+(?:const\s+)?struct\s+\w+\*\s*(\w+)\s*;',hdr))|{'FPDF_WIDESTRING'}
out=[];tab=[]
for u in sorted(x for x in used if x in sig and x in decl):
    ret,args=decl[u]; js=sig[u]; call=[]; pre=[]
    al=[] if args in('','void') else args.split(',')
    assert len(al)==len(js[0]),u
    for i,(a,j) in enumerate(zip(al,js[0])):
        a=a.strip(); ty=re.sub(r'\s*\b\w+$','',a).strip().replace(' *','*')
        if j=='string': pre.append(f'Str s{i}(e,a[{i}]);'); call.append(f's{i}.c()')
        elif ty.endswith('*') or ty in hand: call.append(f'reinterpret_cast<{ty}>(ptr(e,a[{i}]))')
        elif ty in('float','double','FS_FLOAT'): call.append(f'static_cast<{ty}>(num(e,a[{i}]))')
        else: call.append(f'static_cast<{ty}>(whole(e,a[{i}]))')
    n=max(1,len(al)); body=f'napi_value a[{n}];size_t n={n};N.get_cb_info(e,i,&n,a,nullptr,nullptr);'+''.join(pre)
    c=f'{u}({",".join(call)})'
    r=ret.replace(' *','*')
    if r=='void': body+=c+';return nullptr;'
    elif js[1]=='boolean': body+=f'return yes(e,{c});'
    elif r.endswith('*') or r in hand: body+=f'return at(e,(const void*){c});'
    else: body+=f'return val(e,(double){c});'
    out.append(f'static napi_value j_{u}(napi_env e,napi_callback_info i){{{body}}}'); tab.append(f'{{"{u}",j_{u}}},')
miss=sorted(x for x in used if x in sig and x not in decl); print(len(out),'bağ; başlıkta yok:',miss)
open('baglar.inc','w',encoding='utf8',newline='\n').write('// uret.py yazdı; elle değiştirme.\n'+'\n'.join(out)+'\nstatic const struct{const char*n;napi_callback f;} TABLE[]={\n'+'\n'.join(tab)+'\n};\n')
