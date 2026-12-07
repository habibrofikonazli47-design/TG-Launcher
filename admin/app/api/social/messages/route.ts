import { NextRequest, NextResponse } from 'next/server';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { proxySocialRequest } from '@/lib/social-supabase';
import { verifySocialIdentity } from '@/lib/social-auth';
import { mirrorSocialConversationMessage } from '@/lib/firestore-shadow';
export const runtime='nodejs';
export const dynamic='force-dynamic';
async function enabled(){return await isSocialFeatureEnabled('friendsEnabled');}
export async function GET(req:NextRequest){
 if(!(await enabled())) return NextResponse.json({error:'Chat dinonaktifkan oleh admin TG.'},{status:403});
 const user=await verifySocialIdentity(req);if(!user)return NextResponse.json({error:'Token TG tidak valid.'},{status:401});
 const response=await proxySocialRequest(req,'messages');
 if(response.ok){try{const payload=await response.clone().json();const conversationId=String(req.nextUrl.searchParams.get('conversationId')||'');const parts=conversationId.startsWith('dm_')?conversationId.slice(3).split('_'):[];if(parts.length===2&&parts.includes(user.uid)&&parts.every((x:string)=>/^[A-Za-z0-9_-]{1,128}$/.test(x))){const messages=Array.isArray(payload?.messages)?payload.messages:[];await Promise.all(messages.slice(-25).map((row:any)=>mirrorSocialConversationMessage(conversationId,parts,row)));}}catch(error){console.error('[tg-social-message-shadow:get]',error);}}
 return response;
}
export async function POST(req:NextRequest){
 if(!(await enabled())) return NextResponse.json({error:'Chat dinonaktifkan oleh admin TG.'},{status:403});
 const user=await verifySocialIdentity(req);if(!user)return NextResponse.json({error:'Token TG tidak valid.'},{status:401});
 const body=await req.clone().json().catch(()=>({}));
 const response=await proxySocialRequest(req,'messages');
 if(response.ok){try{const payload=await response.clone().json();const message=payload?.message;const target=String(body?.targetUserId||'');if(message?.id&&target&&/^[A-Za-z0-9_-]{1,128}$/.test(target)){const participants=[user.uid,target].sort();const conversationId='dm_'+participants.join('_');await mirrorSocialConversationMessage(conversationId,participants,message);}}catch(error){console.error('[tg-social-message-shadow:post]',error);}}
 return response;
}
