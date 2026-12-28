// uret.py yazdı; elle değiştirme.
static napi_value j_EPDFAction_CreateGoTo(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)EPDFAction_CreateGoTo(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_DEST>(ptr(e,a[1]))));}
static napi_value j_EPDFAction_CreateURI(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return at(e,(const void*)EPDFAction_CreateURI(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),s1.c()));}
static napi_value j_EPDFAnnot_GenerateAppearance(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_GenerateAppearance(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_EPDFAnnot_GetBorderStyle(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)EPDFAnnot_GetBorderStyle(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<float*>(ptr(e,a[1]))));}
static napi_value j_EPDFAnnot_GetCalloutLine(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)EPDFAnnot_GetCalloutLine(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<FS_POINTF*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_EPDFAnnot_GetCalloutLineCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)EPDFAnnot_GetCalloutLineCount(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_EPDFAnnot_GetColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_GetColor(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<FPDFANNOT_COLORTYPE>(whole(e,a[1])),reinterpret_cast<unsigned int*>(ptr(e,a[2])),reinterpret_cast<unsigned int*>(ptr(e,a[3])),reinterpret_cast<unsigned int*>(ptr(e,a[4]))));}
static napi_value j_EPDFAnnot_GetDefaultAppearance(napi_env e,napi_callback_info i){napi_value a[6];size_t n=6;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_GetDefaultAppearance(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<FPDF_STANDARD_FONT*>(ptr(e,a[1])),reinterpret_cast<float*>(ptr(e,a[2])),reinterpret_cast<unsigned int*>(ptr(e,a[3])),reinterpret_cast<unsigned int*>(ptr(e,a[4])),reinterpret_cast<unsigned int*>(ptr(e,a[5]))));}
static napi_value j_EPDFAnnot_GetMKColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_GetMKColor(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<EPDF_MK_COLORTYPE>(whole(e,a[1])),reinterpret_cast<unsigned int*>(ptr(e,a[2])),reinterpret_cast<unsigned int*>(ptr(e,a[3])),reinterpret_cast<unsigned int*>(ptr(e,a[4]))));}
static napi_value j_EPDFAnnot_GetObjectNumber(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)EPDFAnnot_GetObjectNumber(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_EPDFAnnot_GetRectangleDifferences(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_GetRectangleDifferences(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<float*>(ptr(e,a[1])),reinterpret_cast<float*>(ptr(e,a[2])),reinterpret_cast<float*>(ptr(e,a[3])),reinterpret_cast<float*>(ptr(e,a[4]))));}
static napi_value j_EPDFAnnot_GetReplyType(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)EPDFAnnot_GetReplyType(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_EPDFAnnot_GetTextAlignment(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)EPDFAnnot_GetTextAlignment(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_EPDFAnnot_SetAction(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetAction(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<FPDF_ACTION>(ptr(e,a[1]))));}
static napi_value j_EPDFAnnot_SetAppearanceFromPage(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetAppearanceFromPage(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[1])),static_cast<int>(whole(e,a[2]))));}
static napi_value j_EPDFAnnot_SetBorderEffect(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetBorderEffect(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<float>(num(e,a[1]))));}
static napi_value j_EPDFAnnot_SetBorderStyle(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetBorderStyle(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<FPDF_ANNOT_BORDER_STYLE>(whole(e,a[1])),static_cast<float>(num(e,a[2]))));}
static napi_value j_EPDFAnnot_SetCalloutLine(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetCalloutLine(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<const FS_POINTF*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_EPDFAnnot_SetColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetColor(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<FPDFANNOT_COLORTYPE>(whole(e,a[1])),static_cast<unsigned int>(whole(e,a[2])),static_cast<unsigned int>(whole(e,a[3])),static_cast<unsigned int>(whole(e,a[4]))));}
static napi_value j_EPDFAnnot_SetDefaultAppearance(napi_env e,napi_callback_info i){napi_value a[6];size_t n=6;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetDefaultAppearance(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<FPDF_STANDARD_FONT>(whole(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<unsigned int>(whole(e,a[3])),static_cast<unsigned int>(whole(e,a[4])),static_cast<unsigned int>(whole(e,a[5]))));}
static napi_value j_EPDFAnnot_SetIntent(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return yes(e,EPDFAnnot_SetIntent(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),s1.c()));}
static napi_value j_EPDFAnnot_SetLine(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetLine(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<const FS_POINTF*>(ptr(e,a[1])),reinterpret_cast<const FS_POINTF*>(ptr(e,a[2]))));}
static napi_value j_EPDFAnnot_SetLineEndings(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetLineEndings(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<FPDF_ANNOT_LINE_END>(whole(e,a[1])),static_cast<FPDF_ANNOT_LINE_END>(whole(e,a[2]))));}
static napi_value j_EPDFAnnot_SetLinkedAnnot(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return yes(e,EPDFAnnot_SetLinkedAnnot(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),s1.c(),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[2]))));}
static napi_value j_EPDFAnnot_SetRectangleDifferences(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetRectangleDifferences(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<float>(num(e,a[3])),static_cast<float>(num(e,a[4]))));}
static napi_value j_EPDFAnnot_SetReplyType(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetReplyType(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<FPDF_ANNOT_REPLY_TYPE>(whole(e,a[1]))));}
static napi_value j_EPDFAnnot_SetVertices(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFAnnot_SetVertices(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<const FS_POINTF*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_EPDFBookmark_AppendChild(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)EPDFBookmark_AppendChild(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[1])),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[2]))));}
static napi_value j_EPDFBookmark_Create(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)EPDFBookmark_Create(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[1]))));}
static napi_value j_EPDFBookmark_Delete(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFBookmark_Delete(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[1]))));}
static napi_value j_EPDFBookmark_SetDest(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFBookmark_SetDest(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[1])),reinterpret_cast<FPDF_DEST>(ptr(e,a[2]))));}
static napi_value j_EPDFBookmark_SetTitle(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFBookmark_SetTitle(reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[0])),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[1]))));}
static napi_value j_EPDFDest_CreateXYZ(napi_env e,napi_callback_info i){napi_value a[7];size_t n=7;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)EPDFDest_CreateXYZ(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<FPDF_BOOL>(whole(e,a[1])),static_cast<FS_FLOAT>(num(e,a[2])),static_cast<FPDF_BOOL>(whole(e,a[3])),static_cast<FS_FLOAT>(num(e,a[4])),static_cast<FPDF_BOOL>(whole(e,a[5])),static_cast<FS_FLOAT>(num(e,a[6]))));}
static napi_value j_EPDFImageObj_SetJpeg(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFImageObj_SetJpeg(reinterpret_cast<FPDF_PAGE*>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[2])),reinterpret_cast<const uint8_t*>(ptr(e,a[3])),static_cast<size_t>(whole(e,a[4]))));}
static napi_value j_EPDFImageObj_SetPng(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFImageObj_SetPng(reinterpret_cast<FPDF_PAGE*>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[2])),reinterpret_cast<const uint8_t*>(ptr(e,a[3])),static_cast<size_t>(whole(e,a[4]))));}
static napi_value j_EPDFPage_CreateAnnot(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)EPDFPage_CreateAnnot(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<FPDF_ANNOTATION_SUBTYPE>(whole(e,a[1]))));}
static napi_value j_EPDFText_RedactInRect(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDFText_RedactInRect(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<const FS_RECTF*>(ptr(e,a[1])),static_cast<FPDF_BOOL>(whole(e,a[2])),static_cast<FPDF_BOOL>(whole(e,a[3]))));}
static napi_value j_EPDF_IsEncrypted(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDF_IsEncrypted(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_EPDF_IsOwnerUnlocked(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDF_IsOwnerUnlocked(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_EPDF_RemoveEncryption(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,EPDF_RemoveEncryption(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_EPDF_SetEncryption(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);Str s2(e,a[2]);return yes(e,EPDF_SetEncryption(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),s1.c(),s2.c(),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_EPDF_SetMetaText(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return yes(e,EPDF_SetMetaText(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),s1.c(),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[2]))));}
static napi_value j_FORM_OnAfterLoadPage(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FORM_OnAfterLoadPage(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[1])));return nullptr;}
static napi_value j_FORM_OnBeforeClosePage(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FORM_OnBeforeClosePage(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[1])));return nullptr;}
static napi_value j_FPDFAction_GetDest(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFAction_GetDest(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_ACTION>(ptr(e,a[1]))));}
static napi_value j_FPDFAction_GetURIPath(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAction_GetURIPath(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_ACTION>(ptr(e,a[1])),reinterpret_cast<void*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_AddFileAttachment(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFAnnot_AddFileAttachment(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_AddInkStroke(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_AddInkStroke(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<const FS_POINTF*>(ptr(e,a[1])),static_cast<size_t>(whole(e,a[2]))));}
static napi_value j_FPDFAnnot_AppendAttachmentPoints(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_AppendAttachmentPoints(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<const FS_QUADPOINTSF*>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_GetAP(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetAP(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<FPDF_ANNOT_APPEARANCEMODE>(whole(e,a[1])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_GetFileAttachment(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFAnnot_GetFileAttachment(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_FPDFAnnot_GetFlags(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFlags(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_FPDFAnnot_GetFontColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_GetFontColor(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),reinterpret_cast<unsigned int*>(ptr(e,a[2])),reinterpret_cast<unsigned int*>(ptr(e,a[3])),reinterpret_cast<unsigned int*>(ptr(e,a[4]))));}
static napi_value j_FPDFAnnot_GetFontSize(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_GetFontSize(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),reinterpret_cast<float*>(ptr(e,a[2]))));}
static napi_value j_FPDFAnnot_GetFormAdditionalActionJavaScript(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormAdditionalActionJavaScript(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),static_cast<int>(whole(e,a[2])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[3])),static_cast<unsigned long>(whole(e,a[4]))));}
static napi_value j_FPDFAnnot_GetFormControlCount(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormControlCount(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_GetFormFieldAlternateName(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormFieldAlternateName(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_GetFormFieldExportValue(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormFieldExportValue(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_GetFormFieldFlags(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormFieldFlags(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_GetFormFieldName(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormFieldName(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_GetFormFieldType(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormFieldType(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_GetFormFieldValue(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetFormFieldValue(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_GetInkListCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetInkListCount(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_FPDFAnnot_GetInkListPath(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetInkListPath(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<unsigned long>(whole(e,a[1])),reinterpret_cast<FS_POINTF*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_GetLink(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFAnnot_GetLink(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_FPDFAnnot_GetLinkedAnnot(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return at(e,(const void*)FPDFAnnot_GetLinkedAnnot(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),s1.c()));}
static napi_value j_FPDFAnnot_GetNumberValue(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return yes(e,FPDFAnnot_GetNumberValue(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),s1.c(),reinterpret_cast<float*>(ptr(e,a[2]))));}
static napi_value j_FPDFAnnot_GetOptionCount(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetOptionCount(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_GetOptionLabel(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetOptionLabel(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1])),static_cast<int>(whole(e,a[2])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[3])),static_cast<unsigned long>(whole(e,a[4]))));}
static napi_value j_FPDFAnnot_GetRect(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_GetRect(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<FS_RECTF*>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_GetStringValue(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return val(e,(double)FPDFAnnot_GetStringValue(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),s1.c(),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFAnnot_GetSubtype(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAnnot_GetSubtype(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_FPDFAnnot_IsChecked(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_IsChecked(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_RemoveInkList(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_RemoveInkList(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0]))));}
static napi_value j_FPDFAnnot_SetBorder(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_SetBorder(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<float>(num(e,a[3]))));}
static napi_value j_FPDFAnnot_SetFlags(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_SetFlags(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFAnnot_SetRect(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAnnot_SetRect(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),reinterpret_cast<const FS_RECTF*>(ptr(e,a[1]))));}
static napi_value j_FPDFAnnot_SetStringValue(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return yes(e,FPDFAnnot_SetStringValue(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])),s1.c(),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[2]))));}
static napi_value j_FPDFAttachment_GetFile(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAttachment_GetFile(reinterpret_cast<FPDF_ATTACHMENT>(ptr(e,a[0])),reinterpret_cast<void*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2])),reinterpret_cast<unsigned long*>(ptr(e,a[3]))));}
static napi_value j_FPDFAttachment_GetName(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFAttachment_GetName(reinterpret_cast<FPDF_ATTACHMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFAttachment_SetFile(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFAttachment_SetFile(reinterpret_cast<FPDF_ATTACHMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[1])),reinterpret_cast<const void*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFBitmap_Create(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFBitmap_Create(static_cast<int>(whole(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<int>(whole(e,a[2]))));}
static napi_value j_FPDFBitmap_Destroy(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFBitmap_Destroy(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDFBitmap_FillRect(napi_env e,napi_callback_info i){napi_value a[6];size_t n=6;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFBitmap_FillRect(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<int>(whole(e,a[2])),static_cast<int>(whole(e,a[3])),static_cast<int>(whole(e,a[4])),static_cast<FPDF_DWORD>(whole(e,a[5]))));}
static napi_value j_FPDFBitmap_GetBuffer(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFBitmap_GetBuffer(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0]))));}
static napi_value j_FPDFBitmap_GetFormat(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFBitmap_GetFormat(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0]))));}
static napi_value j_FPDFBitmap_GetHeight(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFBitmap_GetHeight(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0]))));}
static napi_value j_FPDFBitmap_GetStride(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFBitmap_GetStride(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0]))));}
static napi_value j_FPDFBitmap_GetWidth(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFBitmap_GetWidth(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0]))));}
static napi_value j_FPDFBookmark_GetDest(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFBookmark_GetDest(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[1]))));}
static napi_value j_FPDFBookmark_GetFirstChild(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFBookmark_GetFirstChild(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[1]))));}
static napi_value j_FPDFBookmark_GetNextSibling(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFBookmark_GetNextSibling(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[1]))));}
static napi_value j_FPDFBookmark_GetTitle(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFBookmark_GetTitle(reinterpret_cast<FPDF_BOOKMARK>(ptr(e,a[0])),reinterpret_cast<void*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFCatalog_IsTagged(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFCatalog_IsTagged(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_FPDFDest_GetDestPageIndex(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFDest_GetDestPageIndex(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_DEST>(ptr(e,a[1]))));}
static napi_value j_FPDFDoc_AddAttachment(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFDoc_AddAttachment(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[1]))));}
static napi_value j_FPDFDoc_DeleteAttachment(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFDoc_DeleteAttachment(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFDoc_GetAttachment(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFDoc_GetAttachment(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFDoc_GetAttachmentCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFDoc_GetAttachmentCount(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_FPDFDoc_GetJavaScriptActionCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFDoc_GetJavaScriptActionCount(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_FPDFFont_GetBaseFontName(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFFont_GetBaseFontName(reinterpret_cast<FPDF_FONT>(ptr(e,a[0])),reinterpret_cast<char*>(ptr(e,a[1])),static_cast<size_t>(whole(e,a[2]))));}
static napi_value j_FPDFFont_GetFlags(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFFont_GetFlags(reinterpret_cast<FPDF_FONT>(ptr(e,a[0]))));}
static napi_value j_FPDFFont_GetFontData(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFFont_GetFontData(reinterpret_cast<FPDF_FONT>(ptr(e,a[0])),reinterpret_cast<uint8_t*>(ptr(e,a[1])),static_cast<size_t>(whole(e,a[2])),reinterpret_cast<size_t*>(ptr(e,a[3]))));}
static napi_value j_FPDFFont_GetGlyphPath(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFFont_GetGlyphPath(reinterpret_cast<FPDF_FONT>(ptr(e,a[0])),static_cast<uint32_t>(whole(e,a[1])),static_cast<float>(num(e,a[2]))));}
static napi_value j_FPDFFont_GetGlyphWidth(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFFont_GetGlyphWidth(reinterpret_cast<FPDF_FONT>(ptr(e,a[0])),static_cast<uint32_t>(whole(e,a[1])),static_cast<float>(num(e,a[2])),reinterpret_cast<float*>(ptr(e,a[3]))));}
static napi_value j_FPDFFont_GetIsEmbedded(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFFont_GetIsEmbedded(reinterpret_cast<FPDF_FONT>(ptr(e,a[0]))));}
static napi_value j_FPDFFont_GetWeight(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFFont_GetWeight(reinterpret_cast<FPDF_FONT>(ptr(e,a[0]))));}
static napi_value j_FPDFFormObj_CountObjects(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFFormObj_CountObjects(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFFormObj_GetObject(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFFormObj_GetObject(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<unsigned long>(whole(e,a[1]))));}
static napi_value j_FPDFFormObj_RemoveObject(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFFormObj_RemoveObject(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[1]))));}
static napi_value j_FPDFGlyphPath_CountGlyphSegments(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFGlyphPath_CountGlyphSegments(reinterpret_cast<FPDF_GLYPHPATH>(ptr(e,a[0]))));}
static napi_value j_FPDFGlyphPath_GetGlyphPathSegment(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFGlyphPath_GetGlyphPathSegment(reinterpret_cast<FPDF_GLYPHPATH>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFImageObj_GetBitmap(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFImageObj_GetBitmap(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFImageObj_GetImageDataRaw(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFImageObj_GetImageDataRaw(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<void*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFImageObj_GetImageFilterCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFImageObj_GetImageFilterCount(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFImageObj_GetImageMetadata(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFImageObj_GetImageMetadata(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<FPDF_PAGE>(ptr(e,a[1])),reinterpret_cast<FPDF_IMAGEOBJ_METADATA*>(ptr(e,a[2]))));}
static napi_value j_FPDFImageObj_GetImagePixelSize(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFImageObj_GetImagePixelSize(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<unsigned int*>(ptr(e,a[1])),reinterpret_cast<unsigned int*>(ptr(e,a[2]))));}
static napi_value j_FPDFImageObj_GetRenderedBitmap(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFImageObj_GetRenderedBitmap(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_PAGE>(ptr(e,a[1])),reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[2]))));}
static napi_value j_FPDFImageObj_SetMatrix(napi_env e,napi_callback_info i){napi_value a[7];size_t n=7;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFImageObj_SetMatrix(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<double>(num(e,a[1])),static_cast<double>(num(e,a[2])),static_cast<double>(num(e,a[3])),static_cast<double>(num(e,a[4])),static_cast<double>(num(e,a[5])),static_cast<double>(num(e,a[6]))));}
static napi_value j_FPDFLink_CloseWebLinks(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFLink_CloseWebLinks(reinterpret_cast<FPDF_PAGELINK>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDFLink_CountRects(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFLink_CountRects(reinterpret_cast<FPDF_PAGELINK>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFLink_CountWebLinks(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFLink_CountWebLinks(reinterpret_cast<FPDF_PAGELINK>(ptr(e,a[0]))));}
static napi_value j_FPDFLink_GetAction(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFLink_GetAction(reinterpret_cast<FPDF_LINK>(ptr(e,a[0]))));}
static napi_value j_FPDFLink_GetDest(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFLink_GetDest(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_LINK>(ptr(e,a[1]))));}
static napi_value j_FPDFLink_GetRect(napi_env e,napi_callback_info i){napi_value a[7];size_t n=7;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFLink_GetRect(reinterpret_cast<FPDF_PAGELINK>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<int>(whole(e,a[2])),reinterpret_cast<double*>(ptr(e,a[3])),reinterpret_cast<double*>(ptr(e,a[4])),reinterpret_cast<double*>(ptr(e,a[5])),reinterpret_cast<double*>(ptr(e,a[6]))));}
static napi_value j_FPDFLink_GetURL(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFLink_GetURL(reinterpret_cast<FPDF_PAGELINK>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<unsigned short*>(ptr(e,a[2])),static_cast<int>(whole(e,a[3]))));}
static napi_value j_FPDFLink_LoadWebLinks(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFLink_LoadWebLinks(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0]))));}
static napi_value j_FPDFPageObjMark_GetName(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObjMark_GetName(reinterpret_cast<FPDF_PAGEOBJECTMARK>(ptr(e,a[0])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2])),reinterpret_cast<unsigned long*>(ptr(e,a[3]))));}
static napi_value j_FPDFPageObj_AddMark(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return at(e,(const void*)FPDFPageObj_AddMark(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),s1.c()));}
static napi_value j_FPDFPageObj_CountMarks(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPageObj_CountMarks(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFPageObj_CreateNewRect(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPageObj_CreateNewRect(static_cast<float>(num(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<float>(num(e,a[3]))));}
static napi_value j_FPDFPageObj_CreateTextObj(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPageObj_CreateTextObj(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_FONT>(ptr(e,a[1])),static_cast<float>(num(e,a[2]))));}
static napi_value j_FPDFPageObj_Destroy(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPageObj_Destroy(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDFPageObj_GetBounds(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_GetBounds(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<float*>(ptr(e,a[1])),reinterpret_cast<float*>(ptr(e,a[2])),reinterpret_cast<float*>(ptr(e,a[3])),reinterpret_cast<float*>(ptr(e,a[4]))));}
static napi_value j_FPDFPageObj_GetFillColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_GetFillColor(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<unsigned int*>(ptr(e,a[1])),reinterpret_cast<unsigned int*>(ptr(e,a[2])),reinterpret_cast<unsigned int*>(ptr(e,a[3])),reinterpret_cast<unsigned int*>(ptr(e,a[4]))));}
static napi_value j_FPDFPageObj_GetMark(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPageObj_GetMark(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<unsigned long>(whole(e,a[1]))));}
static napi_value j_FPDFPageObj_GetMatrix(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_GetMatrix(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<FS_MATRIX*>(ptr(e,a[1]))));}
static napi_value j_FPDFPageObj_GetStrokeColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_GetStrokeColor(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<unsigned int*>(ptr(e,a[1])),reinterpret_cast<unsigned int*>(ptr(e,a[2])),reinterpret_cast<unsigned int*>(ptr(e,a[3])),reinterpret_cast<unsigned int*>(ptr(e,a[4]))));}
static napi_value j_FPDFPageObj_GetType(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPageObj_GetType(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFPageObj_HasTransparency(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_HasTransparency(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFPageObj_NewImageObj(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPageObj_NewImageObj(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_FPDFPageObj_SetFillColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_SetFillColor(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<unsigned int>(whole(e,a[1])),static_cast<unsigned int>(whole(e,a[2])),static_cast<unsigned int>(whole(e,a[3])),static_cast<unsigned int>(whole(e,a[4]))));}
static napi_value j_FPDFPageObj_SetIsActive(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_SetIsActive(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<FPDF_BOOL>(whole(e,a[1]))));}
static napi_value j_FPDFPageObj_SetMatrix(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_SetMatrix(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<const FS_MATRIX*>(ptr(e,a[1]))));}
static napi_value j_FPDFPageObj_SetStrokeColor(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPageObj_SetStrokeColor(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<unsigned int>(whole(e,a[1])),static_cast<unsigned int>(whole(e,a[2])),static_cast<unsigned int>(whole(e,a[3])),static_cast<unsigned int>(whole(e,a[4]))));}
static napi_value j_FPDFPageObj_Transform(napi_env e,napi_callback_info i){napi_value a[7];size_t n=7;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPageObj_Transform(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<double>(num(e,a[1])),static_cast<double>(num(e,a[2])),static_cast<double>(num(e,a[3])),static_cast<double>(num(e,a[4])),static_cast<double>(num(e,a[5])),static_cast<double>(num(e,a[6])));return nullptr;}
static napi_value j_FPDFPageObj_TransformClipPath(napi_env e,napi_callback_info i){napi_value a[7];size_t n=7;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPageObj_TransformClipPath(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<double>(num(e,a[1])),static_cast<double>(num(e,a[2])),static_cast<double>(num(e,a[3])),static_cast<double>(num(e,a[4])),static_cast<double>(num(e,a[5])),static_cast<double>(num(e,a[6])));return nullptr;}
static napi_value j_FPDFPage_CloseAnnot(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_CloseAnnot(reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDFPage_CountObjects(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPage_CountObjects(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0]))));}
static napi_value j_FPDFPage_Delete(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_Delete(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])));return nullptr;}
static napi_value j_FPDFPage_Flatten(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPage_Flatten(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFPage_GenerateContent(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPage_GenerateContent(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0]))));}
static napi_value j_FPDFPage_GetAnnot(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPage_GetAnnot(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFPage_GetAnnotCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPage_GetAnnotCount(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0]))));}
static napi_value j_FPDFPage_GetAnnotIndex(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPage_GetAnnotIndex(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<FPDF_ANNOTATION>(ptr(e,a[1]))));}
static napi_value j_FPDFPage_GetCropBox(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPage_GetCropBox(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<float*>(ptr(e,a[1])),reinterpret_cast<float*>(ptr(e,a[2])),reinterpret_cast<float*>(ptr(e,a[3])),reinterpret_cast<float*>(ptr(e,a[4]))));}
static napi_value j_FPDFPage_GetMediaBox(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPage_GetMediaBox(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<float*>(ptr(e,a[1])),reinterpret_cast<float*>(ptr(e,a[2])),reinterpret_cast<float*>(ptr(e,a[3])),reinterpret_cast<float*>(ptr(e,a[4]))));}
static napi_value j_FPDFPage_GetObject(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPage_GetObject(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFPage_GetRotation(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPage_GetRotation(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0]))));}
static napi_value j_FPDFPage_InsertObject(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_InsertObject(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[1])));return nullptr;}
static napi_value j_FPDFPage_InsertObjectAtIndex(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPage_InsertObjectAtIndex(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[1])),static_cast<size_t>(whole(e,a[2]))));}
static napi_value j_FPDFPage_New(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPage_New(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<double>(num(e,a[2])),static_cast<double>(num(e,a[3]))));}
static napi_value j_FPDFPage_RemoveAnnot(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPage_RemoveAnnot(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFPage_RemoveObject(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPage_RemoveObject(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[1]))));}
static napi_value j_FPDFPage_SetArtBox(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_SetArtBox(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<float>(num(e,a[3])),static_cast<float>(num(e,a[4])));return nullptr;}
static napi_value j_FPDFPage_SetBleedBox(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_SetBleedBox(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<float>(num(e,a[3])),static_cast<float>(num(e,a[4])));return nullptr;}
static napi_value j_FPDFPage_SetCropBox(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_SetCropBox(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<float>(num(e,a[3])),static_cast<float>(num(e,a[4])));return nullptr;}
static napi_value j_FPDFPage_SetRotation(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_SetRotation(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])));return nullptr;}
static napi_value j_FPDFPage_SetTrimBox(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFPage_SetTrimBox(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<float>(num(e,a[3])),static_cast<float>(num(e,a[4])));return nullptr;}
static napi_value j_FPDFPathSegment_GetClose(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPathSegment_GetClose(reinterpret_cast<FPDF_PATHSEGMENT>(ptr(e,a[0]))));}
static napi_value j_FPDFPathSegment_GetPoint(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPathSegment_GetPoint(reinterpret_cast<FPDF_PATHSEGMENT>(ptr(e,a[0])),reinterpret_cast<float*>(ptr(e,a[1])),reinterpret_cast<float*>(ptr(e,a[2]))));}
static napi_value j_FPDFPathSegment_GetType(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPathSegment_GetType(reinterpret_cast<FPDF_PATHSEGMENT>(ptr(e,a[0]))));}
static napi_value j_FPDFPath_CountSegments(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFPath_CountSegments(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFPath_GetDrawMode(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPath_GetDrawMode(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<int*>(ptr(e,a[1])),reinterpret_cast<FPDF_BOOL*>(ptr(e,a[2]))));}
static napi_value j_FPDFPath_GetPathSegment(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFPath_GetPathSegment(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFPath_SetDrawMode(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFPath_SetDrawMode(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<FPDF_BOOL>(whole(e,a[2]))));}
static napi_value j_FPDFSignatureObj_GetByteRange(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFSignatureObj_GetByteRange(reinterpret_cast<FPDF_SIGNATURE>(ptr(e,a[0])),reinterpret_cast<int*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFSignatureObj_GetContents(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFSignatureObj_GetContents(reinterpret_cast<FPDF_SIGNATURE>(ptr(e,a[0])),reinterpret_cast<void*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFSignatureObj_GetDocMDPPermission(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFSignatureObj_GetDocMDPPermission(reinterpret_cast<FPDF_SIGNATURE>(ptr(e,a[0]))));}
static napi_value j_FPDFSignatureObj_GetReason(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFSignatureObj_GetReason(reinterpret_cast<FPDF_SIGNATURE>(ptr(e,a[0])),reinterpret_cast<void*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFSignatureObj_GetSubFilter(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFSignatureObj_GetSubFilter(reinterpret_cast<FPDF_SIGNATURE>(ptr(e,a[0])),reinterpret_cast<char*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFSignatureObj_GetTime(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFSignatureObj_GetTime(reinterpret_cast<FPDF_SIGNATURE>(ptr(e,a[0])),reinterpret_cast<char*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2]))));}
static napi_value j_FPDFTextObj_GetFont(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFTextObj_GetFont(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFTextObj_GetFontSize(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFTextObj_GetFontSize(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<float*>(ptr(e,a[1]))));}
static napi_value j_FPDFTextObj_GetText(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFTextObj_GetText(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[1])),reinterpret_cast<FPDF_WCHAR*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDFTextObj_GetTextRenderMode(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFTextObj_GetTextRenderMode(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDFTextObj_SetTextRenderMode(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFTextObj_SetTextRenderMode(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),static_cast<FPDF_TEXT_RENDERMODE>(whole(e,a[1]))));}
static napi_value j_FPDFText_ClosePage(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFText_ClosePage(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDFText_CountChars(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_CountChars(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0]))));}
static napi_value j_FPDFText_CountRects(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_CountRects(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<int>(whole(e,a[2]))));}
static napi_value j_FPDFText_FindClose(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDFText_FindClose(reinterpret_cast<FPDF_SCHHANDLE>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDFText_FindNext(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_FindNext(reinterpret_cast<FPDF_SCHHANDLE>(ptr(e,a[0]))));}
static napi_value j_FPDFText_FindStart(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFText_FindStart(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2])),static_cast<int>(whole(e,a[3]))));}
static napi_value j_FPDFText_GetBoundedText(napi_env e,napi_callback_info i){napi_value a[7];size_t n=7;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_GetBoundedText(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<double>(num(e,a[1])),static_cast<double>(num(e,a[2])),static_cast<double>(num(e,a[3])),static_cast<double>(num(e,a[4])),reinterpret_cast<unsigned short*>(ptr(e,a[5])),static_cast<int>(whole(e,a[6]))));}
static napi_value j_FPDFText_GetCharBox(napi_env e,napi_callback_info i){napi_value a[6];size_t n=6;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_GetCharBox(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<double*>(ptr(e,a[2])),reinterpret_cast<double*>(ptr(e,a[3])),reinterpret_cast<double*>(ptr(e,a[4])),reinterpret_cast<double*>(ptr(e,a[5]))));}
static napi_value j_FPDFText_GetCharOrigin(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_GetCharOrigin(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<double*>(ptr(e,a[2])),reinterpret_cast<double*>(ptr(e,a[3]))));}
static napi_value j_FPDFText_GetFillColor(napi_env e,napi_callback_info i){napi_value a[6];size_t n=6;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_GetFillColor(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<unsigned int*>(ptr(e,a[2])),reinterpret_cast<unsigned int*>(ptr(e,a[3])),reinterpret_cast<unsigned int*>(ptr(e,a[4])),reinterpret_cast<unsigned int*>(ptr(e,a[5]))));}
static napi_value j_FPDFText_GetFontInfo(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_GetFontInfo(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<void*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3])),reinterpret_cast<int*>(ptr(e,a[4]))));}
static napi_value j_FPDFText_GetFontSize(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_GetFontSize(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFText_GetFontWeight(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_GetFontWeight(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFText_GetLooseCharBox(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_GetLooseCharBox(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<FS_RECTF*>(ptr(e,a[2]))));}
static napi_value j_FPDFText_GetMatrix(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_GetMatrix(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<FS_MATRIX*>(ptr(e,a[2]))));}
static napi_value j_FPDFText_GetRect(napi_env e,napi_callback_info i){napi_value a[6];size_t n=6;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_GetRect(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<double*>(ptr(e,a[2])),reinterpret_cast<double*>(ptr(e,a[3])),reinterpret_cast<double*>(ptr(e,a[4])),reinterpret_cast<double*>(ptr(e,a[5]))));}
static napi_value j_FPDFText_GetSchCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_GetSchCount(reinterpret_cast<FPDF_SCHHANDLE>(ptr(e,a[0]))));}
static napi_value j_FPDFText_GetSchResultIndex(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_GetSchResultIndex(reinterpret_cast<FPDF_SCHHANDLE>(ptr(e,a[0]))));}
static napi_value j_FPDFText_GetTextObject(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFText_GetTextObject(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFText_GetUnicode(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDFText_GetUnicode(reinterpret_cast<FPDF_TEXTPAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDFText_LoadFont(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFText_LoadFont(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<const uint8_t*>(ptr(e,a[1])),static_cast<uint32_t>(whole(e,a[2])),static_cast<int>(whole(e,a[3])),static_cast<FPDF_BOOL>(whole(e,a[4]))));}
static napi_value j_FPDFText_LoadPage(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDFText_LoadPage(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0]))));}
static napi_value j_FPDFText_SetCharcodes(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_SetCharcodes(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<const uint32_t*>(ptr(e,a[1])),static_cast<size_t>(whole(e,a[2]))));}
static napi_value j_FPDFText_SetText(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDFText_SetText(reinterpret_cast<FPDF_PAGEOBJECT>(ptr(e,a[0])),reinterpret_cast<FPDF_WIDESTRING>(ptr(e,a[1]))));}
static napi_value j_FPDF_CloseDocument(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDF_CloseDocument(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDF_ClosePage(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDF_ClosePage(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDF_CloseXObject(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDF_CloseXObject(reinterpret_cast<FPDF_XOBJECT>(ptr(e,a[0])));return nullptr;}
static napi_value j_FPDF_DeviceToPage(napi_env e,napi_callback_info i){napi_value a[10];size_t n=10;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDF_DeviceToPage(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<int>(whole(e,a[2])),static_cast<int>(whole(e,a[3])),static_cast<int>(whole(e,a[4])),static_cast<int>(whole(e,a[5])),static_cast<int>(whole(e,a[6])),static_cast<int>(whole(e,a[7])),reinterpret_cast<double*>(ptr(e,a[8])),reinterpret_cast<double*>(ptr(e,a[9]))));}
static napi_value j_FPDF_FFLDraw(napi_env e,napi_callback_info i){napi_value a[9];size_t n=9;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDF_FFLDraw(reinterpret_cast<FPDF_FORMHANDLE>(ptr(e,a[0])),reinterpret_cast<FPDF_BITMAP>(ptr(e,a[1])),reinterpret_cast<FPDF_PAGE>(ptr(e,a[2])),static_cast<int>(whole(e,a[3])),static_cast<int>(whole(e,a[4])),static_cast<int>(whole(e,a[5])),static_cast<int>(whole(e,a[6])),static_cast<int>(whole(e,a[7])),static_cast<int>(whole(e,a[8])));return nullptr;}
static napi_value j_FPDF_GetDocPermissions(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDF_GetDocPermissions(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_FPDF_GetFileVersion(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDF_GetFileVersion(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<int*>(ptr(e,a[1]))));}
static napi_value j_FPDF_GetLastError(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDF_GetLastError());}
static napi_value j_FPDF_GetMetaText(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return val(e,(double)FPDF_GetMetaText(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),s1.c(),reinterpret_cast<void*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3]))));}
static napi_value j_FPDF_GetPageCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDF_GetPageCount(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_FPDF_GetPageHeightF(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDF_GetPageHeightF(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0]))));}
static napi_value j_FPDF_GetPageSizeByIndexF(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDF_GetPageSizeByIndexF(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),reinterpret_cast<FS_SIZEF*>(ptr(e,a[2]))));}
static napi_value j_FPDF_GetPageWidthF(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDF_GetPageWidthF(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0]))));}
static napi_value j_FPDF_GetSignatureCount(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return val(e,(double)FPDF_GetSignatureCount(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0]))));}
static napi_value j_FPDF_GetSignatureObject(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDF_GetSignatureObject(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDF_ImportNPagesToOne(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDF_ImportNPagesToOne(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<float>(num(e,a[1])),static_cast<float>(num(e,a[2])),static_cast<size_t>(whole(e,a[3])),static_cast<size_t>(whole(e,a[4]))));}
static napi_value j_FPDF_ImportPagesByIndex(napi_env e,napi_callback_info i){napi_value a[5];size_t n=5;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDF_ImportPagesByIndex(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[1])),reinterpret_cast<const int*>(ptr(e,a[2])),static_cast<unsigned long>(whole(e,a[3])),static_cast<int>(whole(e,a[4]))));}
static napi_value j_FPDF_LoadCustomDocument(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);Str s1(e,a[1]);return at(e,(const void*)FPDF_LoadCustomDocument(reinterpret_cast<FPDF_FILEACCESS*>(ptr(e,a[0])),s1.c()));}
static napi_value j_FPDF_LoadPage(napi_env e,napi_callback_info i){napi_value a[2];size_t n=2;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDF_LoadPage(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),static_cast<int>(whole(e,a[1]))));}
static napi_value j_FPDF_MovePages(napi_env e,napi_callback_info i){napi_value a[4];size_t n=4;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDF_MovePages(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<const int*>(ptr(e,a[1])),static_cast<unsigned long>(whole(e,a[2])),static_cast<int>(whole(e,a[3]))));}
static napi_value j_FPDF_NewFormObjectFromXObject(napi_env e,napi_callback_info i){napi_value a[1];size_t n=1;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDF_NewFormObjectFromXObject(reinterpret_cast<FPDF_XOBJECT>(ptr(e,a[0]))));}
static napi_value j_FPDF_NewXObjectFromPage(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return at(e,(const void*)FPDF_NewXObjectFromPage(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[1])),static_cast<int>(whole(e,a[2]))));}
static napi_value j_FPDF_PageToDevice(napi_env e,napi_callback_info i){napi_value a[10];size_t n=10;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDF_PageToDevice(reinterpret_cast<FPDF_PAGE>(ptr(e,a[0])),static_cast<int>(whole(e,a[1])),static_cast<int>(whole(e,a[2])),static_cast<int>(whole(e,a[3])),static_cast<int>(whole(e,a[4])),static_cast<int>(whole(e,a[5])),static_cast<double>(num(e,a[6])),static_cast<double>(num(e,a[7])),reinterpret_cast<int*>(ptr(e,a[8])),reinterpret_cast<int*>(ptr(e,a[9]))));}
static napi_value j_FPDF_RenderPageBitmap(napi_env e,napi_callback_info i){napi_value a[8];size_t n=8;N.get_cb_info(e,i,&n,a,nullptr,nullptr);FPDF_RenderPageBitmap(reinterpret_cast<FPDF_BITMAP>(ptr(e,a[0])),reinterpret_cast<FPDF_PAGE>(ptr(e,a[1])),static_cast<int>(whole(e,a[2])),static_cast<int>(whole(e,a[3])),static_cast<int>(whole(e,a[4])),static_cast<int>(whole(e,a[5])),static_cast<int>(whole(e,a[6])),static_cast<int>(whole(e,a[7])));return nullptr;}
static napi_value j_FPDF_SaveAsCopy(napi_env e,napi_callback_info i){napi_value a[3];size_t n=3;N.get_cb_info(e,i,&n,a,nullptr,nullptr);return yes(e,FPDF_SaveAsCopy(reinterpret_cast<FPDF_DOCUMENT>(ptr(e,a[0])),reinterpret_cast<FPDF_FILEWRITE*>(ptr(e,a[1])),static_cast<FPDF_DWORD>(whole(e,a[2]))));}
static const struct{const char*n;napi_callback f;} TABLE[]={
{"EPDFAction_CreateGoTo",j_EPDFAction_CreateGoTo},
{"EPDFAction_CreateURI",j_EPDFAction_CreateURI},
{"EPDFAnnot_GenerateAppearance",j_EPDFAnnot_GenerateAppearance},
{"EPDFAnnot_GetBorderStyle",j_EPDFAnnot_GetBorderStyle},
{"EPDFAnnot_GetCalloutLine",j_EPDFAnnot_GetCalloutLine},
{"EPDFAnnot_GetCalloutLineCount",j_EPDFAnnot_GetCalloutLineCount},
{"EPDFAnnot_GetColor",j_EPDFAnnot_GetColor},
{"EPDFAnnot_GetDefaultAppearance",j_EPDFAnnot_GetDefaultAppearance},
{"EPDFAnnot_GetMKColor",j_EPDFAnnot_GetMKColor},
{"EPDFAnnot_GetObjectNumber",j_EPDFAnnot_GetObjectNumber},
{"EPDFAnnot_GetRectangleDifferences",j_EPDFAnnot_GetRectangleDifferences},
{"EPDFAnnot_GetReplyType",j_EPDFAnnot_GetReplyType},
{"EPDFAnnot_GetTextAlignment",j_EPDFAnnot_GetTextAlignment},
{"EPDFAnnot_SetAction",j_EPDFAnnot_SetAction},
{"EPDFAnnot_SetAppearanceFromPage",j_EPDFAnnot_SetAppearanceFromPage},
{"EPDFAnnot_SetBorderEffect",j_EPDFAnnot_SetBorderEffect},
{"EPDFAnnot_SetBorderStyle",j_EPDFAnnot_SetBorderStyle},
{"EPDFAnnot_SetCalloutLine",j_EPDFAnnot_SetCalloutLine},
{"EPDFAnnot_SetColor",j_EPDFAnnot_SetColor},
{"EPDFAnnot_SetDefaultAppearance",j_EPDFAnnot_SetDefaultAppearance},
{"EPDFAnnot_SetIntent",j_EPDFAnnot_SetIntent},
{"EPDFAnnot_SetLine",j_EPDFAnnot_SetLine},
{"EPDFAnnot_SetLineEndings",j_EPDFAnnot_SetLineEndings},
{"EPDFAnnot_SetLinkedAnnot",j_EPDFAnnot_SetLinkedAnnot},
{"EPDFAnnot_SetRectangleDifferences",j_EPDFAnnot_SetRectangleDifferences},
{"EPDFAnnot_SetReplyType",j_EPDFAnnot_SetReplyType},
{"EPDFAnnot_SetVertices",j_EPDFAnnot_SetVertices},
{"EPDFBookmark_AppendChild",j_EPDFBookmark_AppendChild},
{"EPDFBookmark_Create",j_EPDFBookmark_Create},
{"EPDFBookmark_Delete",j_EPDFBookmark_Delete},
{"EPDFBookmark_SetDest",j_EPDFBookmark_SetDest},
{"EPDFBookmark_SetTitle",j_EPDFBookmark_SetTitle},
{"EPDFDest_CreateXYZ",j_EPDFDest_CreateXYZ},
{"EPDFImageObj_SetJpeg",j_EPDFImageObj_SetJpeg},
{"EPDFImageObj_SetPng",j_EPDFImageObj_SetPng},
{"EPDFPage_CreateAnnot",j_EPDFPage_CreateAnnot},
{"EPDFText_RedactInRect",j_EPDFText_RedactInRect},
{"EPDF_IsEncrypted",j_EPDF_IsEncrypted},
{"EPDF_IsOwnerUnlocked",j_EPDF_IsOwnerUnlocked},
{"EPDF_RemoveEncryption",j_EPDF_RemoveEncryption},
{"EPDF_SetEncryption",j_EPDF_SetEncryption},
{"EPDF_SetMetaText",j_EPDF_SetMetaText},
{"FORM_OnAfterLoadPage",j_FORM_OnAfterLoadPage},
{"FORM_OnBeforeClosePage",j_FORM_OnBeforeClosePage},
{"FPDFAction_GetDest",j_FPDFAction_GetDest},
{"FPDFAction_GetURIPath",j_FPDFAction_GetURIPath},
{"FPDFAnnot_AddFileAttachment",j_FPDFAnnot_AddFileAttachment},
{"FPDFAnnot_AddInkStroke",j_FPDFAnnot_AddInkStroke},
{"FPDFAnnot_AppendAttachmentPoints",j_FPDFAnnot_AppendAttachmentPoints},
{"FPDFAnnot_GetAP",j_FPDFAnnot_GetAP},
{"FPDFAnnot_GetFileAttachment",j_FPDFAnnot_GetFileAttachment},
{"FPDFAnnot_GetFlags",j_FPDFAnnot_GetFlags},
{"FPDFAnnot_GetFontColor",j_FPDFAnnot_GetFontColor},
{"FPDFAnnot_GetFontSize",j_FPDFAnnot_GetFontSize},
{"FPDFAnnot_GetFormAdditionalActionJavaScript",j_FPDFAnnot_GetFormAdditionalActionJavaScript},
{"FPDFAnnot_GetFormControlCount",j_FPDFAnnot_GetFormControlCount},
{"FPDFAnnot_GetFormFieldAlternateName",j_FPDFAnnot_GetFormFieldAlternateName},
{"FPDFAnnot_GetFormFieldExportValue",j_FPDFAnnot_GetFormFieldExportValue},
{"FPDFAnnot_GetFormFieldFlags",j_FPDFAnnot_GetFormFieldFlags},
{"FPDFAnnot_GetFormFieldName",j_FPDFAnnot_GetFormFieldName},
{"FPDFAnnot_GetFormFieldType",j_FPDFAnnot_GetFormFieldType},
{"FPDFAnnot_GetFormFieldValue",j_FPDFAnnot_GetFormFieldValue},
{"FPDFAnnot_GetInkListCount",j_FPDFAnnot_GetInkListCount},
{"FPDFAnnot_GetInkListPath",j_FPDFAnnot_GetInkListPath},
{"FPDFAnnot_GetLink",j_FPDFAnnot_GetLink},
{"FPDFAnnot_GetLinkedAnnot",j_FPDFAnnot_GetLinkedAnnot},
{"FPDFAnnot_GetNumberValue",j_FPDFAnnot_GetNumberValue},
{"FPDFAnnot_GetOptionCount",j_FPDFAnnot_GetOptionCount},
{"FPDFAnnot_GetOptionLabel",j_FPDFAnnot_GetOptionLabel},
{"FPDFAnnot_GetRect",j_FPDFAnnot_GetRect},
{"FPDFAnnot_GetStringValue",j_FPDFAnnot_GetStringValue},
{"FPDFAnnot_GetSubtype",j_FPDFAnnot_GetSubtype},
{"FPDFAnnot_IsChecked",j_FPDFAnnot_IsChecked},
{"FPDFAnnot_RemoveInkList",j_FPDFAnnot_RemoveInkList},
{"FPDFAnnot_SetBorder",j_FPDFAnnot_SetBorder},
{"FPDFAnnot_SetFlags",j_FPDFAnnot_SetFlags},
{"FPDFAnnot_SetRect",j_FPDFAnnot_SetRect},
{"FPDFAnnot_SetStringValue",j_FPDFAnnot_SetStringValue},
{"FPDFAttachment_GetFile",j_FPDFAttachment_GetFile},
{"FPDFAttachment_GetName",j_FPDFAttachment_GetName},
{"FPDFAttachment_SetFile",j_FPDFAttachment_SetFile},
{"FPDFBitmap_Create",j_FPDFBitmap_Create},
{"FPDFBitmap_Destroy",j_FPDFBitmap_Destroy},
{"FPDFBitmap_FillRect",j_FPDFBitmap_FillRect},
{"FPDFBitmap_GetBuffer",j_FPDFBitmap_GetBuffer},
{"FPDFBitmap_GetFormat",j_FPDFBitmap_GetFormat},
{"FPDFBitmap_GetHeight",j_FPDFBitmap_GetHeight},
{"FPDFBitmap_GetStride",j_FPDFBitmap_GetStride},
{"FPDFBitmap_GetWidth",j_FPDFBitmap_GetWidth},
{"FPDFBookmark_GetDest",j_FPDFBookmark_GetDest},
{"FPDFBookmark_GetFirstChild",j_FPDFBookmark_GetFirstChild},
{"FPDFBookmark_GetNextSibling",j_FPDFBookmark_GetNextSibling},
{"FPDFBookmark_GetTitle",j_FPDFBookmark_GetTitle},
{"FPDFCatalog_IsTagged",j_FPDFCatalog_IsTagged},
{"FPDFDest_GetDestPageIndex",j_FPDFDest_GetDestPageIndex},
{"FPDFDoc_AddAttachment",j_FPDFDoc_AddAttachment},
{"FPDFDoc_DeleteAttachment",j_FPDFDoc_DeleteAttachment},
{"FPDFDoc_GetAttachment",j_FPDFDoc_GetAttachment},
{"FPDFDoc_GetAttachmentCount",j_FPDFDoc_GetAttachmentCount},
{"FPDFDoc_GetJavaScriptActionCount",j_FPDFDoc_GetJavaScriptActionCount},
{"FPDFFont_GetBaseFontName",j_FPDFFont_GetBaseFontName},
{"FPDFFont_GetFlags",j_FPDFFont_GetFlags},
{"FPDFFont_GetFontData",j_FPDFFont_GetFontData},
{"FPDFFont_GetGlyphPath",j_FPDFFont_GetGlyphPath},
{"FPDFFont_GetGlyphWidth",j_FPDFFont_GetGlyphWidth},
{"FPDFFont_GetIsEmbedded",j_FPDFFont_GetIsEmbedded},
{"FPDFFont_GetWeight",j_FPDFFont_GetWeight},
{"FPDFFormObj_CountObjects",j_FPDFFormObj_CountObjects},
{"FPDFFormObj_GetObject",j_FPDFFormObj_GetObject},
{"FPDFFormObj_RemoveObject",j_FPDFFormObj_RemoveObject},
{"FPDFGlyphPath_CountGlyphSegments",j_FPDFGlyphPath_CountGlyphSegments},
{"FPDFGlyphPath_GetGlyphPathSegment",j_FPDFGlyphPath_GetGlyphPathSegment},
{"FPDFImageObj_GetBitmap",j_FPDFImageObj_GetBitmap},
{"FPDFImageObj_GetImageDataRaw",j_FPDFImageObj_GetImageDataRaw},
{"FPDFImageObj_GetImageFilterCount",j_FPDFImageObj_GetImageFilterCount},
{"FPDFImageObj_GetImageMetadata",j_FPDFImageObj_GetImageMetadata},
{"FPDFImageObj_GetImagePixelSize",j_FPDFImageObj_GetImagePixelSize},
{"FPDFImageObj_GetRenderedBitmap",j_FPDFImageObj_GetRenderedBitmap},
{"FPDFImageObj_SetMatrix",j_FPDFImageObj_SetMatrix},
{"FPDFLink_CloseWebLinks",j_FPDFLink_CloseWebLinks},
{"FPDFLink_CountRects",j_FPDFLink_CountRects},
{"FPDFLink_CountWebLinks",j_FPDFLink_CountWebLinks},
{"FPDFLink_GetAction",j_FPDFLink_GetAction},
{"FPDFLink_GetDest",j_FPDFLink_GetDest},
{"FPDFLink_GetRect",j_FPDFLink_GetRect},
{"FPDFLink_GetURL",j_FPDFLink_GetURL},
{"FPDFLink_LoadWebLinks",j_FPDFLink_LoadWebLinks},
{"FPDFPageObjMark_GetName",j_FPDFPageObjMark_GetName},
{"FPDFPageObj_AddMark",j_FPDFPageObj_AddMark},
{"FPDFPageObj_CountMarks",j_FPDFPageObj_CountMarks},
{"FPDFPageObj_CreateNewRect",j_FPDFPageObj_CreateNewRect},
{"FPDFPageObj_CreateTextObj",j_FPDFPageObj_CreateTextObj},
{"FPDFPageObj_Destroy",j_FPDFPageObj_Destroy},
{"FPDFPageObj_GetBounds",j_FPDFPageObj_GetBounds},
{"FPDFPageObj_GetFillColor",j_FPDFPageObj_GetFillColor},
{"FPDFPageObj_GetMark",j_FPDFPageObj_GetMark},
{"FPDFPageObj_GetMatrix",j_FPDFPageObj_GetMatrix},
{"FPDFPageObj_GetStrokeColor",j_FPDFPageObj_GetStrokeColor},
{"FPDFPageObj_GetType",j_FPDFPageObj_GetType},
{"FPDFPageObj_HasTransparency",j_FPDFPageObj_HasTransparency},
{"FPDFPageObj_NewImageObj",j_FPDFPageObj_NewImageObj},
{"FPDFPageObj_SetFillColor",j_FPDFPageObj_SetFillColor},
{"FPDFPageObj_SetIsActive",j_FPDFPageObj_SetIsActive},
{"FPDFPageObj_SetMatrix",j_FPDFPageObj_SetMatrix},
{"FPDFPageObj_SetStrokeColor",j_FPDFPageObj_SetStrokeColor},
{"FPDFPageObj_Transform",j_FPDFPageObj_Transform},
{"FPDFPageObj_TransformClipPath",j_FPDFPageObj_TransformClipPath},
{"FPDFPage_CloseAnnot",j_FPDFPage_CloseAnnot},
{"FPDFPage_CountObjects",j_FPDFPage_CountObjects},
{"FPDFPage_Delete",j_FPDFPage_Delete},
{"FPDFPage_Flatten",j_FPDFPage_Flatten},
{"FPDFPage_GenerateContent",j_FPDFPage_GenerateContent},
{"FPDFPage_GetAnnot",j_FPDFPage_GetAnnot},
{"FPDFPage_GetAnnotCount",j_FPDFPage_GetAnnotCount},
{"FPDFPage_GetAnnotIndex",j_FPDFPage_GetAnnotIndex},
{"FPDFPage_GetCropBox",j_FPDFPage_GetCropBox},
{"FPDFPage_GetMediaBox",j_FPDFPage_GetMediaBox},
{"FPDFPage_GetObject",j_FPDFPage_GetObject},
{"FPDFPage_GetRotation",j_FPDFPage_GetRotation},
{"FPDFPage_InsertObject",j_FPDFPage_InsertObject},
{"FPDFPage_InsertObjectAtIndex",j_FPDFPage_InsertObjectAtIndex},
{"FPDFPage_New",j_FPDFPage_New},
{"FPDFPage_RemoveAnnot",j_FPDFPage_RemoveAnnot},
{"FPDFPage_RemoveObject",j_FPDFPage_RemoveObject},
{"FPDFPage_SetArtBox",j_FPDFPage_SetArtBox},
{"FPDFPage_SetBleedBox",j_FPDFPage_SetBleedBox},
{"FPDFPage_SetCropBox",j_FPDFPage_SetCropBox},
{"FPDFPage_SetRotation",j_FPDFPage_SetRotation},
{"FPDFPage_SetTrimBox",j_FPDFPage_SetTrimBox},
{"FPDFPathSegment_GetClose",j_FPDFPathSegment_GetClose},
{"FPDFPathSegment_GetPoint",j_FPDFPathSegment_GetPoint},
{"FPDFPathSegment_GetType",j_FPDFPathSegment_GetType},
{"FPDFPath_CountSegments",j_FPDFPath_CountSegments},
{"FPDFPath_GetDrawMode",j_FPDFPath_GetDrawMode},
{"FPDFPath_GetPathSegment",j_FPDFPath_GetPathSegment},
{"FPDFPath_SetDrawMode",j_FPDFPath_SetDrawMode},
{"FPDFSignatureObj_GetByteRange",j_FPDFSignatureObj_GetByteRange},
{"FPDFSignatureObj_GetContents",j_FPDFSignatureObj_GetContents},
{"FPDFSignatureObj_GetDocMDPPermission",j_FPDFSignatureObj_GetDocMDPPermission},
{"FPDFSignatureObj_GetReason",j_FPDFSignatureObj_GetReason},
{"FPDFSignatureObj_GetSubFilter",j_FPDFSignatureObj_GetSubFilter},
{"FPDFSignatureObj_GetTime",j_FPDFSignatureObj_GetTime},
{"FPDFTextObj_GetFont",j_FPDFTextObj_GetFont},
{"FPDFTextObj_GetFontSize",j_FPDFTextObj_GetFontSize},
{"FPDFTextObj_GetText",j_FPDFTextObj_GetText},
{"FPDFTextObj_GetTextRenderMode",j_FPDFTextObj_GetTextRenderMode},
{"FPDFTextObj_SetTextRenderMode",j_FPDFTextObj_SetTextRenderMode},
{"FPDFText_ClosePage",j_FPDFText_ClosePage},
{"FPDFText_CountChars",j_FPDFText_CountChars},
{"FPDFText_CountRects",j_FPDFText_CountRects},
{"FPDFText_FindClose",j_FPDFText_FindClose},
{"FPDFText_FindNext",j_FPDFText_FindNext},
{"FPDFText_FindStart",j_FPDFText_FindStart},
{"FPDFText_GetBoundedText",j_FPDFText_GetBoundedText},
{"FPDFText_GetCharBox",j_FPDFText_GetCharBox},
{"FPDFText_GetCharOrigin",j_FPDFText_GetCharOrigin},
{"FPDFText_GetFillColor",j_FPDFText_GetFillColor},
{"FPDFText_GetFontInfo",j_FPDFText_GetFontInfo},
{"FPDFText_GetFontSize",j_FPDFText_GetFontSize},
{"FPDFText_GetFontWeight",j_FPDFText_GetFontWeight},
{"FPDFText_GetLooseCharBox",j_FPDFText_GetLooseCharBox},
{"FPDFText_GetMatrix",j_FPDFText_GetMatrix},
{"FPDFText_GetRect",j_FPDFText_GetRect},
{"FPDFText_GetSchCount",j_FPDFText_GetSchCount},
{"FPDFText_GetSchResultIndex",j_FPDFText_GetSchResultIndex},
{"FPDFText_GetTextObject",j_FPDFText_GetTextObject},
{"FPDFText_GetUnicode",j_FPDFText_GetUnicode},
{"FPDFText_LoadFont",j_FPDFText_LoadFont},
{"FPDFText_LoadPage",j_FPDFText_LoadPage},
{"FPDFText_SetCharcodes",j_FPDFText_SetCharcodes},
{"FPDFText_SetText",j_FPDFText_SetText},
{"FPDF_CloseDocument",j_FPDF_CloseDocument},
{"FPDF_ClosePage",j_FPDF_ClosePage},
{"FPDF_CloseXObject",j_FPDF_CloseXObject},
{"FPDF_DeviceToPage",j_FPDF_DeviceToPage},
{"FPDF_FFLDraw",j_FPDF_FFLDraw},
{"FPDF_GetDocPermissions",j_FPDF_GetDocPermissions},
{"FPDF_GetFileVersion",j_FPDF_GetFileVersion},
{"FPDF_GetLastError",j_FPDF_GetLastError},
{"FPDF_GetMetaText",j_FPDF_GetMetaText},
{"FPDF_GetPageCount",j_FPDF_GetPageCount},
{"FPDF_GetPageHeightF",j_FPDF_GetPageHeightF},
{"FPDF_GetPageSizeByIndexF",j_FPDF_GetPageSizeByIndexF},
{"FPDF_GetPageWidthF",j_FPDF_GetPageWidthF},
{"FPDF_GetSignatureCount",j_FPDF_GetSignatureCount},
{"FPDF_GetSignatureObject",j_FPDF_GetSignatureObject},
{"FPDF_ImportNPagesToOne",j_FPDF_ImportNPagesToOne},
{"FPDF_ImportPagesByIndex",j_FPDF_ImportPagesByIndex},
{"FPDF_LoadCustomDocument",j_FPDF_LoadCustomDocument},
{"FPDF_LoadPage",j_FPDF_LoadPage},
{"FPDF_MovePages",j_FPDF_MovePages},
{"FPDF_NewFormObjectFromXObject",j_FPDF_NewFormObjectFromXObject},
{"FPDF_NewXObjectFromPage",j_FPDF_NewXObjectFromPage},
{"FPDF_PageToDevice",j_FPDF_PageToDevice},
{"FPDF_RenderPageBitmap",j_FPDF_RenderPageBitmap},
{"FPDF_SaveAsCopy",j_FPDF_SaveAsCopy},
};
