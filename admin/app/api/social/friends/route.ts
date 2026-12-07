import { NextRequest, NextResponse } from 'next/server';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { proxySocialRequest } from '@/lib/social-supabase';
import { mirrorSocialFriendship } from '@/lib/firestore-shadow';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){
 if(!(await isSocialFeatureEnabled('friendsEnabled'))) return NextResponse.json({error:'Fitur pertemanan dinonaktifkan oleh admin TG.'},{status:403});
 const response=await proxySocialRequest(req,'friends');
 if(response.ok){try{const payload=await response.clone().json();const items=Array.isArray(payload?.items)?payload.items:[];await Promise.all(items.map((row:any)=>mirrorSocialFriendship(row)));}catch(error){console.error('[tg-social-friendship-shadow]',error);}}
 return response;
}
export async function POST(req:NextRequest){
 if(!(await isSocialFeatureEnabled('friendsEnabled'))) return NextResponse.json({error:'Fitur pertemanan dinonaktifkan oleh admin TG.'},{status:403});
 return proxySocialRequest(req,'friends');
}
