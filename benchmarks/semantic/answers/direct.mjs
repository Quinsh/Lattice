// Frozen author preferences. Each row has a direct answer, a helpful but
// incomplete neighboring note, the desired question and, sometimes, an exact
// lookup cue. One Space. Data is synthetic. Include every row in results.
// Strict success uses only the direct answer. Lenient success counts either
// note of that row. Exact lookup is for the direct note only.
// Rows 1-8 contain old reminders. 9-16 contain a related concrete detail
// that cannot resolve the query. Four exact queries per group are controls.
const rows=[
 ["The library's lending counter opens at noon and shuts at six every Sunday. The cafe closes an hour earlier.","Look up the library hours on Sunday before promising Lara we can study together.","what are the library hours on Sunday","noon"],
 ["Sourdough\n\nPer loaf use 750g of strong white flour, 510g water and 150g of starter. Mix, rest for an hour, then fold.","Find out how much flour I need for the sourdough. Add it to tomorrow's shopping list.","how much flour do I need for sourdough","750g"],
 ["College pool\n\nGuest swims are $8. Students can still enter free if they bring ID.","Ask the lifeguard about the swimming pool guest fee next time I visit campus.","swimming pool guest fee","guest swims"],
 ["Mochi's haircut at the pet salon is booked for Thursday afternoon. Drop him off by two.","Work out which day to take the dog to the groomer. Must avoid the appointment with the plumber.","what day do I take the dog to the groomer","Mochi"],
 ["ID pictures for the passport application cost $12 for two prints at the pharmacy.","Passport photo price? Need to know before I go to the post office.","passport photo price"],
 ["We can leave the van on level three of the municipal garage until morning. Keep the ticket. The plates are checked at the gate.","Find overnight parking for the van near city hall. Ask the attendant whether I need to keep the ticket.","where is overnight parking for the van"],
 ["Reserved two rooms in the attic at the Harbor Inn. Refunds are possible up to 72 hours before arrival.","Double-check the hotel cancellation deadline and ask our cousins to confirm their plans.","hotel cancellation deadline"],
 ["Our film club's rehearsal moved to Studio C above the bakery. Lift at the back, accessible until ten.","Where are we rehearsing for the film club? Need to tell the cast before the weekend.","where are we rehearsing for the film club"],
 ["Keys\n\nThe brass one unlocks the rear entrance of our flat. The black one fits the mailbox.","The red apartment key opens the lobby cabinet. Don't leave the back door propped open.","which apartment key opens the back door","brass"],
 ["Terminal 2 on Monday evening. Rosa offered to pick me up after my flight lands. Meet her at the curb.","On Monday I need to collect my checked luggage at the airport before leaving baggage claim.","who will collect me at the airport on Monday","Rosa"],
 ["Bring my niece home from her swimming lesson at 4:30. My sister will handle drop-off.","My niece left her costume at the pool after swimming. Check the towel basket during pickup.","what time is pickup for my niece after swimming","4:30"],
 ["The optician quoted thirty dollars for replacing the broken left lens on my spectacles. Ready on Friday.","I need to replace a scratched lens on my camera. Check how much the shop charges for secondhand glass.","how much to replace the cracked lens in my glasses","optician"],
 ["Quiet hours start at ten on weeknights and eleven on Saturdays. Keep the TV low until eight in the morning.","Building meeting. Everyone agreed we need quiet hours in the evening because the upper floors are noisy.","when do quiet hours begin on weeknights"],
 ["Studio lease\n\nThe lease expires on August 31. Give written notice a month beforehand.","Studio lease renewal will cost an extra $45 a month. Email the landlord to check whether utilities are included.","when does the studio lease end"],
 ["For the graduation recital, wear black trousers with a white shirt and polished black shoes.","Graduation recital dress rehearsal starts at the music school on Friday at seven. Doors close five minutes early.","what do I wear for the graduation recital"],
 ["The courier left the parcel in the brown crate behind the potting shed. A photo came through by email.","Delivery reference KY994. Courier expected today between eight and noon. Keep an eye on the parcel tracker.","where did the courier leave my parcel"],
];
export const docs=rows.flatMap(([a,b],i)=>i%2?[b,a]:[a,b]);
export const judgments=rows.flatMap(([a,b,q,exact],i)=>{
 const direct=i*2+1+(i%2), second=i*2+2-(i%2);
 return [{group:i<8?'reminders':'details',target:direct,second,q},...(exact?[{group:'exact',target:direct,q:exact}]:[])];
});
export const cases=[{key:'direct answers',docs,qs:judgments.map(j=>j.q)}];
